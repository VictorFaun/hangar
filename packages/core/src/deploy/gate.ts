/**
 * ci-gate (especificación 5): el comando forzado de la llave de GitHub. Lee el pedido de
 * SSH_ORIGINAL_COMMAND, valida todo y, para un deploy, recibe el paquete por stdin.
 * Corre como `apps`.
 */
import { recordWorkflow } from '../workflows';
import { rm } from 'node:fs/promises';
import { audit } from '../audit';
import { getApp, loadConfig, type ConfigModel } from '../config/load';
import type { ResolvedEnv } from '../config/types';
import { GateExit, HangarError, LockedError, RevertedError } from '../errors';
import { RE, releaseName } from '../naming';
import type { Sys } from '../sys';
import { VERSION } from '../version';
import { idOf } from '../vars';
import { migrationHook } from '../data/migrations';
import { extractPackage, PackageError, receivePackage } from './extract';
import { activateRelease, type DeployOptions, type DeployResult } from './release';

export type Scope = 'standard' | 'protected';

export class GateError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'GateError';
  }
}

export interface UnitRef {
  app: string;
  component?: string;
}

export type GateRequest =
  | { cmd: 'ping' }
  | { cmd: 'resolve'; unit: UnitRef; branch: string; env?: string }
  | { cmd: 'deploy'; unit: UnitRef; commit: string; branch: string; repo: string; env?: string; workflow?: number };

/** Lo que fija el comando forzado de la llave: su alcance y, si es la llave de una app, cuál (D-110). */
export interface GateKey {
  scope: Scope;
  app?: string;
}

const GATE_USAGE = 'uso: ci-gate --scope=standard|protected [--app=<app>]';

/** Argumentos de ci-gate: `--scope=<alcance>` y, en las llaves de una app, `--app=<app>`. Nada más. */
export function parseGateKey(argv: string[]): GateKey {
  const scopes = argv.filter((a) => a.startsWith('--scope='));
  const apps = argv.filter((a) => a.startsWith('--app='));
  if (scopes.length !== 1 || apps.length > 1 || argv.length !== 1 + apps.length) throw new GateError(GATE_USAGE, GateExit.INVALID);
  const v = scopes[0]!.slice('--scope='.length);
  if (v !== 'standard' && v !== 'protected') throw new GateError(`alcance inválido: ${v.slice(0, 32)}`, GateExit.INVALID);
  if (apps.length === 0) return { scope: v };
  const app = apps[0]!.slice('--app='.length);
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(app)) throw new GateError(`app inválida: ${app.slice(0, 32)}`, GateExit.INVALID);
  return { scope: v, app };
}

/** Solo el alcance (las llaves del servidor). */
export function parseScope(argv: string[]): Scope {
  const key = parseGateKey(argv);
  if (key.app) throw new GateError(GATE_USAGE, GateExit.INVALID);
  return key.scope;
}

function parseUnit(text: string | undefined): UnitRef {
  const m = /^([a-z][a-z0-9-]{0,30})(?:\/([a-z][a-z0-9]{0,15}))?$/.exec(text ?? '');
  if (!m) throw new GateError(`unidad inválida: "${(text ?? '').slice(0, 64)}"`, GateExit.INVALID);
  return { app: m[1]!, ...(m[2] ? { component: m[2] } : {}) };
}

function check(re: RegExp, value: string | undefined, what: string): string {
  if (value === undefined || !re.test(value)) throw new GateError(`${what} inválido: "${(value ?? '').slice(0, 64)}"`, GateExit.INVALID);
  return value;
}

/** Parsea SSH_ORIGINAL_COMMAND. Se separa por espacios: nunca pasa por un shell. */
export function parseGateCommand(text: string | undefined): GateRequest {
  const all = (text ?? '').trim().split(/\s+/).filter(Boolean);
  // --workflow=<revisión>: la manda el workflow generado por ci setup (D-107); los antiguos no.
  const flags = all.filter((p) => p.startsWith('--'));
  const parts = all.filter((p) => !p.startsWith('--'));
  let workflow: number | undefined;
  for (const f of flags) {
    const m = /^--workflow=([1-9][0-9]{0,3})$/.exec(f);
    if (!m || workflow !== undefined) throw new GateError(`opción inválida: "${f.slice(0, 64)}"`, GateExit.INVALID);
    workflow = Number(m[1]);
  }
  const [cmd, ...a] = parts;
  switch (cmd) {
    case 'ping':
      if (a.length > 0) break;
      return { cmd: 'ping' };
    case 'resolve': {
      if (a.length < 2 || a.length > 3) break;
      const env = a[2] !== undefined ? check(RE.name, a[2], 'entorno') : undefined;
      return { cmd: 'resolve', unit: parseUnit(a[0]), branch: check(RE.branch, a[1], 'rama'), ...(env ? { env } : {}) };
    }
    case 'deploy': {
      if (a.length < 4 || a.length > 5) break;
      const env = a[4] !== undefined ? check(RE.name, a[4], 'entorno') : undefined;
      return {
        cmd: 'deploy',
        unit: parseUnit(a[0]),
        commit: check(RE.commit, a[1], 'commit'),
        branch: check(RE.branch, a[2], 'rama'),
        repo: check(RE.repo, a[3], 'repo'),
        ...(env ? { env } : {}),
        ...(workflow !== undefined ? { workflow } : {}),
      };
    }
  }
  throw new GateError('pedido inválido: usa ping, resolve <unidad> <rama> [entorno] o deploy <unidad> <commit> <rama> <repo> [entorno] [--workflow=<revisión>]', GateExit.INVALID);
}

/** Entornos destino de un pedido (especificación 5, «Reglas»). */
export function resolveTargets(model: ConfigModel, unit: UnitRef, branch: string, env?: string): ResolvedEnv[] {
  const app = model.apps.get(unit.app);
  if (!app) throw new GateError(`no existe la app "${unit.app}" en el registro`, GateExit.INVALID);
  if (app.isProject && !unit.component) throw new GateError(`${unit.app} es un proyecto: indica <proyecto>/<componente>`, GateExit.INVALID);
  if (!app.isProject && unit.component) throw new GateError(`${unit.app} es una app sola: no tiene componentes`, GateExit.INVALID);
  if (unit.component && !app.components.includes(unit.component)) throw new GateError(`${unit.app} no tiene el componente ${unit.component}`, GateExit.INVALID);
  const units = getApp(model, unit.app).units.filter((u) => u.component === unit.component);
  if (env) {
    const u = units.find((x) => x.env === env);
    if (!u) throw new GateError(`${unit.app} no tiene el entorno ${env}`, GateExit.INVALID);
    if (u.branch && u.branch !== branch) throw new GateError(`${u.ref} se despliega desde la rama ${u.branch}, no desde ${branch}`, GateExit.FORBIDDEN);
    return [u];
  }
  const targets = units.filter((u) => u.branch === branch && u.deploy !== 'manual');
  if (targets.length === 0) throw new GateError(`ningún entorno de ${unit.app}${unit.component ? `/${unit.component}` : ''} se despliega desde la rama ${branch}`, GateExit.NO_TARGET);
  return targets;
}

export function resolveInfo(targets: ResolvedEnv[]) {
  const isProtected = targets.some((u) => u.protected);
  return {
    targets: targets.map((u) => ({ ref: u.ref, env: u.env, protected: u.protected, ...(u.domain ? { domain: u.domain } : {}) })),
    environments: targets.map((u) => u.env).join(','),
    protected: isProtected,
    github_environment: isProtected ? 'production' : 'auto',
  };
}

export interface GateIO {
  stdin: AsyncIterable<Uint8Array>;
  write(text: string): void;
}

export interface GateHooks {
  beforeActivate?: DeployOptions['beforeActivate'];
}

/** Código de salida de ci-gate para un error. */
export function gateCode(err: unknown): number {
  if (err instanceof GateError) return err.code;
  if (err instanceof PackageError) return GateExit.INVALID;
  if (err instanceof LockedError) return GateExit.LOCKED;
  if (err instanceof RevertedError) return err.gateCode;
  if (err instanceof HangarError) return err.exitCode >= 2 && err.exitCode <= 5 ? err.exitCode : GateExit.UNEXPECTED;
  return GateExit.UNEXPECTED;
}

/** Ejecuta un pedido completo. Devuelve el código de salida; la salida va por io.write. */
export async function runGate(sys: Sys, key: Scope | GateKey, commandText: string | undefined, io: GateIO, hooks: GateHooks = {}): Promise<number> {
  const { scope, app: keyApp } = typeof key === 'string' ? { scope: key, app: undefined } : key;
  const req = parseGateCommand(commandText);
  if (req.cmd === 'ping') {
    io.write(`hangar ${VERSION}\n`);
    return GateExit.OK;
  }
  if (keyApp !== undefined && req.unit.app !== keyApp) throw new GateError(`esta llave es de ${keyApp}: no puede desplegar ${req.unit.app}`, GateExit.FORBIDDEN);
  const model = await loadConfig(sys.paths);
  const targets = resolveTargets(model, req.unit, req.branch, req.env);
  if (req.cmd === 'resolve') {
    io.write(`${JSON.stringify(resolveInfo(targets))}\n`);
    return GateExit.OK;
  }

  const registryRepo = targets[0]!.repo;
  if (!registryRepo || registryRepo.toLowerCase() !== req.repo.toLowerCase()) {
    throw new GateError(`el repo ${req.repo} no es el registrado para ${targets[0]!.app} (${registryRepo ?? 'sin repo'})`, GateExit.FORBIDDEN);
  }
  const forbidden = targets.filter((u) => u.protected && scope !== 'protected');
  if (forbidden.length > 0) throw new GateError(`${forbidden.map((u) => u.ref).join(', ')} es protegido: necesita la llave protegida (environment production)`, GateExit.FORBIDDEN);

  // Sin --workflow es un workflow corto con @v1 (revisión 1): doctor y el panel avisan que es antiguo.
  await recordWorkflow(sys, targets.map((u) => u.ref), { revision: req.workflow ?? 1, repo: req.repo }).catch(() => undefined);
  const pkg = await receivePackage(sys, io.stdin);
  const results: DeployResult[] = [];
  let code: number = GateExit.OK;
  try {
    for (const u of targets) {
      const release = releaseName(req.commit, sys.now());
      const meta = { commit: req.commit, branch: req.branch, repo: req.repo, created_at: sys.now().toISOString() };
      try {
        io.write(`→ ${u.ref}: extrayendo ${release}\n`);
        const ex = await extractPackage(pkg, sys.paths.releaseDir(idOf(u), release));
        io.write(`  ${ex.files} entradas, ${(ex.bytes / 1024 / 1024).toFixed(1)} MB\n`);
        const r = await activateRelease(sys, u, release, { meta, beforeActivate: hooks.beforeActivate ?? migrationHook(sys) });
        results.push(r);
        await audit(sys, 'deploy', { ref: u.ref, release, commit: req.commit, branch: req.branch, scope }, 'ok');
      } catch (err) {
        const c = gateCode(err);
        results.push({ ref: u.ref, release, result: c === GateExit.MIGRATION_FAILED ? 'migration_failed' : c === GateExit.DEPLOY_REVERTED ? 'reverted' : 'failed', message: (err as Error).message, duration_ms: 0 });
        await audit(sys, 'deploy', { ref: u.ref, release, commit: req.commit, branch: req.branch, scope }, c === GateExit.DEPLOY_REVERTED ? 'reverted' : 'error', (err as Error).message);
        io.write(`error: ${(err as Error).message}\n`);
        if (code === GateExit.OK) code = c;
      }
    }
  } finally {
    await rm(pkg, { force: true });
  }
  io.write(`HANGAR_RESULT ${JSON.stringify({ ok: code === GateExit.OK, code, results })}\n`);
  return code;
}
