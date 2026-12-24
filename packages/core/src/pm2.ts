/**
 * PM2 bajo el usuario hangar-apps (plan 1.1 y 1.3). hangar genera `shared/ecosystem.config.cjs`
 * con el .env completo más las `vars` del registro, y maneja los procesos `<unidad>-<entorno>`.
 */
import path from 'node:path';
import type { ResolvedEnv } from './config/types';
import { HangarError } from './errors';
import { listDir, readText, writeFile } from './fsx';
import { mutate, query, type Sys } from './sys';
import { allEntries, idOf, readEnvFile } from './vars';

import { APPS_USER } from './naming';

export { APPS_USER };

function nvmDir(sys: Sys): string {
  return path.join(sys.paths.appsHome, '.nvm');
}

function compareNodeVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** Carpeta bin de la versión de Node instalada con nvm que coincide con `spec` (por ejemplo 24 o 24.1.0). */
export async function appsNodeBin(sys: Sys, spec: string): Promise<string | undefined> {
  const versions = (await listDir(path.join(nvmDir(sys), 'versions', 'node'))).filter((v) => {
    const clean = v.replace(/^v/, '');
    return clean === spec || clean.startsWith(`${spec}.`);
  });
  versions.sort(compareNodeVersions);
  const best = versions[versions.length - 1];
  return best ? path.join(nvmDir(sys), 'versions', 'node', best, 'bin') : undefined;
}

/** Node por defecto de apps (alias default de nvm). Es el que ejecuta PM2. */
export async function defaultNodeBin(sys: Sys): Promise<string> {
  const alias = ((await readText(path.join(nvmDir(sys), 'alias', 'default'))) ?? '24').trim();
  const bin = await appsNodeBin(sys, alias.replace(/^v/, ''));
  if (!bin) throw new HangarError('no se encontró el Node de apps (nvm). Corre el instalador.');
  return bin;
}

/** Instala con nvm la versión pedida si falta. */
export async function ensureNodeVersion(sys: Sys, spec: string): Promise<string> {
  const have = await appsNodeBin(sys, spec);
  if (have) return have;
  sys.log.step(`Instalando Node ${spec} para apps (nvm)…`);
  const script = 'source "$HOME/.nvm/nvm.sh" && nvm install "$1" >/dev/null';
  const r = await mutate(sys, 'bash', ['-c', script, '_', spec], { user: APPS_USER, cwd: '/', timeoutMs: 600_000 });
  if (r.exitCode !== 0) throw new HangarError(`no se pudo instalar Node ${spec}: ${r.stderr}`);
  if (sys.dryRun) return path.join(nvmDir(sys), 'versions', 'node', `v${spec}`, 'bin');
  const bin = await appsNodeBin(sys, spec);
  if (!bin) throw new HangarError(`nvm no dejó instalado Node ${spec}`);
  return bin;
}

async function pm2Env(sys: Sys): Promise<{ bin: string; env: Record<string, string> }> {
  const bin = await defaultNodeBin(sys);
  return {
    bin,
    env: {
      PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
      HOME: sys.paths.appsHome,
      PM2_HOME: path.join(sys.paths.appsHome, '.pm2'),
    },
  };
}

function runAs(sys: Sys): string | undefined {
  // Si ya corremos como apps (ci-gate), no hace falta cambiar de usuario.
  return sys.isRoot ? APPS_USER : undefined;
}

/** pm2 que cambia algo (start, reload, stop, delete, save). */
export async function pm2(sys: Sys, args: string[]): Promise<void> {
  const { bin, env } = await pm2Env(sys);
  const user = runAs(sys);
  const r = await mutate(sys, path.join(bin, 'pm2'), args, { env, ...(user ? { user } : {}), cwd: '/' });
  if (r.exitCode !== 0) throw new HangarError(`pm2 ${args[0]} falló: ${(r.stderr || r.stdout).trim().split('\n').slice(-5).join('\n')}`);
}

export interface Pm2Process {
  name: string;
  status: string;
  pid?: number;
  restarts: number;
  cpu: number;
  memory: number;
  uptime?: number;
  instances: number;
}

/** Estado de los procesos (pm2 jlist). */
interface Pm2Raw {
  name?: string;
  pid?: number;
  monit?: { cpu?: number; memory?: number };
  pm2_env?: { status?: string; restart_time?: number; pm_uptime?: number };
}

export async function pm2List(sys: Sys): Promise<Pm2Process[]> {
  let bin: string;
  let env: Record<string, string>;
  try {
    ({ bin, env } = await pm2Env(sys));
  } catch {
    return [];
  }
  const user = runAs(sys);
  const r = await query(sys, path.join(bin, 'pm2'), ['jlist'], { env, ...(user ? { user } : {}), cwd: '/' });
  if (r.exitCode !== 0) return [];
  let data: unknown;
  try {
    data = JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
  } catch {
    return [];
  }
  const byName = new Map<string, Pm2Process>();
  for (const p of data as Pm2Raw[]) {
    const name = String(p.name);
    const prev = byName.get(name);
    const proc: Pm2Process = {
      name,
      status: String(p.pm2_env?.status ?? 'unknown'),
      ...(p.pid ? { pid: Number(p.pid) } : {}),
      restarts: Number(p.pm2_env?.restart_time ?? 0) + (prev?.restarts ?? 0),
      cpu: Number(p.monit?.cpu ?? 0) + (prev?.cpu ?? 0),
      memory: Number(p.monit?.memory ?? 0) + (prev?.memory ?? 0),
      ...(p.pm2_env?.pm_uptime ? { uptime: Number(p.pm2_env.pm_uptime) } : {}),
      instances: (prev?.instances ?? 0) + 1,
    };
    if (prev && prev.status === 'online' && proc.status !== 'online') proc.status = `${proc.status} (parcial)`;
    byName.set(name, proc);
  }
  return [...byName.values()];
}

/**
 * Archivo de entrada de la API: el de `scripts.start` si es `node <archivo>`, si no `main`,
 * si no el primero que exista de index.js, server.js, app.js.
 */
export async function detectEntry(releaseDir: string): Promise<string> {
  const pkgText = await readText(path.join(releaseDir, 'package.json'));
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as { main?: string; scripts?: Record<string, string> };
      const start = pkg.scripts?.start?.trim();
      if (start) {
        const tokens = start.split(/\s+/);
        if (tokens[0] === 'node') {
          const file = tokens.slice(1).find((t) => !t.startsWith('-'));
          if (file && /^[A-Za-z0-9_./-]+$/.test(file) && !file.split('/').includes('..')) return file.replace(/^\.\//, '');
        }
      }
      if (pkg.main && /^[A-Za-z0-9_./-]+$/.test(pkg.main) && !pkg.main.split('/').includes('..')) return pkg.main.replace(/^\.\//, '');
    } catch {
      // package.json inválido: se usa el archivo por defecto
    }
  }
  for (const f of ['index.js', 'server.js', 'app.js']) {
    if ((await readText(path.join(releaseDir, f))) !== undefined) return f;
  }
  return 'index.js';
}

/** Variables finales: el .env completo + las `vars` del registro (gana vars). */
export async function processEnv(sys: Sys, u: ResolvedEnv): Promise<{ env: Record<string, string>; overridden: string[] }> {
  const f = await readEnvFile(sys, idOf(u));
  const base = f ? allEntries(f) : {};
  const overridden = Object.keys(u.vars).filter((k) => k in base && base[k] !== u.vars[k]);
  return { env: { ...base, ...u.vars }, overridden };
}

export interface EcosystemInput {
  unit: ResolvedEnv;
  interpreter: string;
  script: string;
  env: Record<string, string>;
}

export function renderEcosystem(sys: Sys, input: EcosystemInput): string {
  const u = input.unit;
  const id = idOf(u);
  const app = {
    name: u.vhost,
    cwd: sys.paths.currentLink(id),
    script: input.script,
    interpreter: input.interpreter,
    exec_mode: u.instances > 1 ? 'cluster' : 'fork',
    instances: u.instances,
    max_memory_restart: u.memory_limit,
    autorestart: true,
    // Espera creciente entre reinicios (0,1 s, ×1,5, tope 15 s): si MySQL tarda en volver, PM2 sigue
    // intentando en vez de agotar sus reintentos y dejar la app detenida (D-123).
    exp_backoff_restart_delay: 100,
    kill_timeout: 5000,
    listen_timeout: 10000,
    time: true,
    merge_logs: true,
    out_file: path.join(sys.paths.logsDir(id), 'out.log'),
    error_file: path.join(sys.paths.logsDir(id), 'error.log'),
    env: input.env,
  };
  return `// Generado por hangar para ${u.ref}: no editar a mano (incluye variables secretas).\nmodule.exports = { apps: [${JSON.stringify(app, null, 2)}] };\n`;
}

/** Escribe el ecosystem del entorno. Devuelve true si cambió. */
export async function writeEcosystem(sys: Sys, u: ResolvedEnv, releaseDir: string | undefined): Promise<boolean> {
  const bin = await ensureNodeVersion(sys, u.node);
  const script = releaseDir ? await detectEntry(releaseDir) : 'index.js';
  const { env, overridden } = await processEnv(sys, u);
  for (const k of overridden) sys.log.warn(`${u.ref}: ${k} está en el .env y en vars del registro; gana vars`);
  const content = renderEcosystem(sys, { unit: u, interpreter: path.join(bin, 'node'), script, env });
  return writeFile(sys, sys.paths.ecosystemFile(idOf(u)), content, { mode: 0o600, owner: APPS_USER, group: APPS_USER, secret: true });
}

/** Arranca o recarga (sin cortes con 2+ instancias) con las variables nuevas, y guarda la lista. */
export async function startOrReload(sys: Sys, u: ResolvedEnv): Promise<void> {
  await pm2(sys, ['startOrReload', sys.paths.ecosystemFile(idOf(u)), '--update-env']);
  await pm2(sys, ['save', '--force']);
}

export async function stopProcess(sys: Sys, name: string): Promise<void> {
  const procs = await pm2List(sys);
  if (!procs.some((p) => p.name === name)) return;
  await pm2(sys, ['stop', name]);
  await pm2(sys, ['save', '--force']);
}

export async function deleteProcess(sys: Sys, name: string): Promise<void> {
  const procs = await pm2List(sys);
  if (!procs.some((p) => p.name === name)) return;
  await pm2(sys, ['delete', name]);
  await pm2(sys, ['save', '--force']);
}
