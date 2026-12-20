/**
 * Llaves de deploy en /home/hangar-deploy/.ssh/authorized_keys (especificación 5, D-110).
 *
 * Hay dos clases de llaves, cada una con su comando forzado:
 * - Las del servidor (`--scope=standard|protected`): las crea el instalador y sirven para
 *   cualquier app. `hangar ci rotate-keys` las cambia.
 * - Las de una app (`--scope=… --app=<app>`): las crea `hangar ci keys <app>` (o el panel) y
 *   ci-gate las rechaza para cualquier otra app. Cada repo tiene así su propia llave: si se
 *   filtra, solo sirve para desplegar esa app, y cambiarla no toca los demás repos.
 *
 * Las privadas no quedan en el servidor: se devuelven una sola vez.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Scope } from './deploy/gate';
import { ensureDir, ensureTmpDir, readText, writeFile } from './fsx';
import { APPS_USER, DEPLOY_USER, RE } from './naming';
import { mutateOk, record, type Sys } from './sys';
import { InvalidInputError } from './errors';

export const SCOPES: Scope[] = ['standard', 'protected'];

export interface DeployKeyLine {
  scope: Scope;
  /** Presente en las llaves de una app. */
  app?: string;
}

export interface GeneratedKey {
  scope: Scope;
  publicKey?: string;
  /** Se muestra una sola vez y no queda en el servidor. */
  privateKey?: string;
}

const LINE_RE = /command="sudo -u [a-z-]+ \/opt\/hangar\/current\/bin\/ci-gate --scope=(standard|protected)(?: --app=([a-z][a-z0-9-]{0,30}))?"/;

export function authorizedKeyLine(scope: Scope, publicKey: string, app?: string): string {
  if (app !== undefined && !RE.name.test(app)) throw new InvalidInputError(`app inválida: "${app}"`);
  const command = `sudo -u ${APPS_USER} /opt/hangar/current/bin/ci-gate --scope=${scope}${app ? ` --app=${app}` : ''}`;
  return `command="${command}",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ${publicKey.trim()}`;
}

/** Qué dice una línea de authorized_keys (undefined si no es de hangar). */
export function parseKeyLine(line: string): DeployKeyLine | undefined {
  const m = LINE_RE.exec(line);
  if (!m) return undefined;
  return { scope: m[1] as Scope, ...(m[2] ? { app: m[2] } : {}) };
}

async function readLines(sys: Sys): Promise<string[]> {
  return ((await readText(sys.paths.deployAuthorizedKeys)) ?? '').split('\n').filter((l) => l.trim() !== '');
}

async function writeLines(sys: Sys, lines: string[], detail: string): Promise<void> {
  const file = sys.paths.deployAuthorizedKeys;
  if (sys.dryRun) {
    record(sys, { action: 'write', target: file, detail });
    return;
  }
  await ensureDir(sys, path.dirname(file), { mode: 0o700, owner: DEPLOY_USER, group: DEPLOY_USER });
  await writeFile(sys, file, lines.join('\n') + '\n', { mode: 0o600, owner: DEPLOY_USER, group: DEPLOY_USER });
}

/** Llaves de hangar instaladas, sin las públicas. */
export async function listDeployKeys(sys: Sys): Promise<DeployKeyLine[]> {
  return (await readLines(sys)).map(parseKeyLine).filter((k): k is DeployKeyLine => k !== undefined);
}

/**
 * Reemplaza en authorized_keys las llaves de `target` (las del servidor si `app` no está) por un
 * par nuevo de cada alcance. Las demás líneas quedan igual.
 */
export async function replaceKeys(sys: Sys, target: { scopes: Scope[]; app?: string }): Promise<GeneratedKey[]> {
  const matches = (line: string, scope: Scope) => {
    const k = parseKeyLine(line);
    return k !== undefined && k.scope === scope && k.app === target.app;
  };
  if (sys.dryRun) {
    for (const s of target.scopes) record(sys, { action: 'write', target: sys.paths.deployAuthorizedKeys, detail: `llave nueva ${s}${target.app ? ` de ${target.app}` : ''}` });
    return target.scopes.map((scope) => ({ scope }));
  }
  await ensureTmpDir(sys);
  const tmp = await mkdtemp(path.join(sys.paths.tmpDir, 'keys-'));
  try {
    const out: GeneratedKey[] = [];
    let lines = await readLines(sys);
    for (const scope of target.scopes) {
      const key = path.join(tmp, scope);
      const comment = target.app ? `hangar-${scope}-${target.app}` : `hangar-${scope}`;
      await mutateOk(sys, 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', key]);
      const publicKey = (await readFile(`${key}.pub`, 'utf8')).trim();
      const privateKey = await readFile(key, 'utf8');
      lines = [...lines.filter((l) => !matches(l, scope)), authorizedKeyLine(scope, publicKey, target.app)];
      out.push({ scope, publicKey, privateKey });
    }
    await writeLines(sys, lines, 'llaves nuevas');
    return out;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Quita las llaves de una app (al borrarla). Devuelve true si había alguna. */
export async function removeAppKeys(sys: Sys, app: string): Promise<boolean> {
  const lines = await readLines(sys);
  const keep = lines.filter((l) => parseKeyLine(l)?.app !== app);
  if (keep.length === lines.length) return false;
  await writeLines(sys, keep, `quita las llaves de ${app}`);
  return true;
}
