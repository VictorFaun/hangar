import { createPaths, type Paths } from '@hangar/core';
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
export function cliContext(opts: GlobalOptions): CliContext {
  const root = process.env.HANGAR_ROOT && process.env.HANGAR_ROOT.length > 0 ? process.env.HANGAR_ROOT : '/';
  return { paths: createPaths(root), out: createOutput(Boolean(opts.json)) };
}
