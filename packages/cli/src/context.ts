import { createPaths, createSys, type Change, type Logger, type Origin, type Paths, type Sys } from '@hangar/core';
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

function origin(): Origin {
  const o = process.env.HANGAR_ORIGIN;
  return o === 'cron' || o === 'panel' ? o : 'cli';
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
  const sys = createSys({ root: rootDir(), dryRun, log: cliLogger(out, dryRun), origin: origin() });
  if (dryRun) out.info('Modo --dry-run: no se cambia nada.');
  return { sys, out };
}
