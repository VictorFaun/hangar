/**
 * Plantillas con eta. Las de fábrica vienen en <paquete>/templates; una copia en
 * /etc/hangar/templates con la misma ruta relativa tiene prioridad.
 */
import { Eta } from 'eta';
import path from 'node:path';
import { readText } from './fsx';
import type { Sys } from './sys';

const eta = new Eta({ autoEscape: false, autoTrim: [false, 'nl'], useWith: false });

export function factoryTemplatesDir(sys: Sys): string {
  return path.join(sys.packageDir, 'templates');
}

/** Ruta efectiva de una plantilla: la propia del servidor si existe, si no la de fábrica. */
export async function resolveTemplate(sys: Sys, name: string): Promise<{ file: string; custom: boolean; text: string }> {
  const custom = path.join(sys.paths.userTemplatesDir, ...name.split('/'));
  const customText = await readText(custom);
  if (customText !== undefined) return { file: custom, custom: true, text: customText };
  const factory = path.join(factoryTemplatesDir(sys), ...name.split('/'));
  const text = await readText(factory);
  if (text === undefined) throw new Error(`no existe la plantilla ${name} (${factory})`);
  return { file: factory, custom: false, text };
}

/** Plantilla propia de /etc/hangar/templates (nginx.template). */
export async function readCustomTemplate(sys: Sys, file: string): Promise<string> {
  const full = path.join(sys.paths.userTemplatesDir, file);
  const text = await readText(full);
  if (text === undefined) throw new Error(`no existe la plantilla propia ${full}`);
  return text;
}

export function renderString(template: string, data: object): string {
  return eta.renderString(template, data);
}

export async function render(sys: Sys, name: string, data: object): Promise<string> {
  const t = await resolveTemplate(sys, name);
  return renderString(t.text, data);
}
