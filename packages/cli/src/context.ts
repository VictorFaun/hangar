import { createPaths, createSys, PANEL_SYSTEM_USER, type Change, type Logger, type Origin, type Paths, type Sys } from '@hangar/core';
import { createOutput, type Output } from './output';

export interface GlobalOptions {
  json?: boolean;
}

export interface CliContext {
  paths: Paths;
  out: Output;
}

/**
 * Raíz del sistema de archivos. En producción es "/". HANGAR_ROOT existe solo para
 * pruebas: permite correr el CLI sobre una carpeta temporal.
 */
function rootDir(): string {
  return process.env.HANGAR_ROOT && process.env.HANGAR_ROOT.length > 0 ? process.env.HANGAR_ROOT : '/';
}

export function cliContext(opts: GlobalOptions): CliContext {
  return { paths: createPaths(rootDir()), out: createOutput(Boolean(opts.json)) };
}

/** panel-api corre como el usuario "panel" y llama a hangar con sudo (plan 2.1). */
export const fromPanel = (): boolean => process.env.SUDO_USER === PANEL_SYSTEM_USER;

/** Entrada estándar completa, sin el salto de línea final (secretos y registros que manda el panel). */
export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

/**
 * Una actualización que el panel lanzó con systemd-run (D-109) corre como root sin SUDO_USER;
 * trae HANGAR_ORIGIN=panel para quedar en la auditoría a nombre de quien la pidió. sudo no deja
 * pasar HANGAR_ORIGIN (env_reset), así que el panel no puede fijarla en sus otras llamadas.
 */
const delegatedFromPanel = (): boolean => !process.env.SUDO_USER && process.env.HANGAR_ORIGIN === 'panel';

function origin(): Origin {
  if (fromPanel() || delegatedFromPanel()) return 'panel';
  return process.env.HANGAR_ORIGIN === 'cron' ? 'cron' : 'cli';
}

/**
 * Desde el panel, el usuario y la IP de la persona que hizo la acción (los pasa panel-api por
 * sudo con env_keep). Se validan: un valor raro queda como "panel" y sin IP.
 */
function panelActor(): { actor?: string; ip?: string } {
  if (!fromPanel() && !delegatedFromPanel()) return {};
  const user = process.env.HANGAR_ACTOR ?? '';
  const ip = process.env.HANGAR_ACTOR_IP ?? '';
  return {
    actor: /^[a-z][a-z0-9._-]{1,31}$/.test(user) ? `panel:${user}` : 'panel',
    ...(/^[0-9a-fA-F.:]{2,45}$/.test(ip) ? { ip } : {}),
  };
}

function printChange(c: Change): void {
  const verb: Record<Change['action'], string> = {
    write: 'escribir',
    mkdir: 'crear carpeta',
    symlink: 'enlazar',
    remove: 'borrar',
    move: 'mover',
    exec: 'ejecutar',
    chmod: 'permisos',
    sql: 'SQL',
    other: 'cambio',
  };
  process.stdout.write(`  · ${verb[c.action]}: ${c.target}${c.detail ? ` (${c.detail})` : ''}\n`);
  if (c.diff) {
    const body = c.diff
      .split('\n')
      .filter((l) => !l.startsWith('Index:') && !l.startsWith('====='))
      .map((l) => `      ${l}`)
      .join('\n');
    process.stdout.write(`${body}\n`);
  }
}

export function cliLogger(out: Output, dryRun: boolean): Logger {
  const debug = Boolean(process.env.HANGAR_DEBUG);
  return {
    step: (m) => out.info(`→ ${m}`),
    info: (m) => out.info(m),
    warn: (m) => out.warn(m),
    debug: (m) => {
      if (debug) process.stderr.write(`[debug] ${m}\n`);
    },
    change: (c) => {
      if (dryRun && !out.json) printChange(c);
    },
  };
}

export function cliSys(opts: GlobalOptions & { dryRun?: boolean }): { sys: Sys; out: Output } {
  const out = createOutput(Boolean(opts.json));
  const dryRun = Boolean(opts.dryRun);
  const sys = createSys({ root: rootDir(), dryRun, log: cliLogger(out, dryRun), origin: origin(), ...panelActor() });
  if (dryRun) out.info('Modo --dry-run: no se cambia nada.');
  return { sys, out };
}
