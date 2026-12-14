/**
 * Edición del registro (/etc/hangar/apps/*.yml) y de server.yml conservando comentarios.
 * Cada cambio se valida completo antes de escribirse.
 */
import { isMap, parseDocument, type Document } from 'yaml';
import { buildModel, hasErrors, parseRegistryYaml, parseServerYaml, type ConfigModel } from './config/load';
import { formatIssue, parseYaml, type ConfigIssue } from './config/source';
import type { RegistryInput } from './config/resolve';
import { InvalidInputError, NotFoundError } from './errors';
import { readText, remove, writeFile } from './fsx';
import type { Sys } from './sys';

export async function readRegistryDoc(sys: Sys, app: string): Promise<Document> {
  const text = await readText(sys.paths.appFile(app));
  if (text === undefined) throw new NotFoundError(`no existe el registro de "${app}"`);
  return parseDocument(text);
}

export async function readServerDoc(sys: Sys): Promise<Document> {
  const text = await readText(sys.paths.serverYml);
  if (text === undefined) throw new NotFoundError('no existe server.yml');
  return parseDocument(text);
}

/**
 * Modelo con un registro reemplazado (o quitado, con null), validado junto con todos los
 * demás para detectar dominios, puertos o bases repetidas. Lanza si no es válido.
 */
export function modelWithRegistry(model: ConfigModel, app: string, text: string | null): ConfigModel {
  const issues: ConfigIssue[] = [];
  const inputs: RegistryInput[] = [];
  const sources = new Map(model.sources);
  for (const [name, src] of model.sources) {
    if (name === app) continue;
    const r = parseRegistryYaml(`apps/${name}.yml`, String(src.doc), name);
    if (r.input) inputs.push(r.input);
  }
  sources.delete(app);
  if (text !== null) {
    const r = parseRegistryYaml(`apps/${app}.yml`, text, app);
    issues.push(...r.issues);
    if (r.input) inputs.push(r.input);
    const parsed = parseYaml(`apps/${app}.yml`, text);
    if (parsed.source) sources.set(app, parsed.source);
  }
  const built = buildModel(model.server, inputs);
  issues.push(...built.issues.filter((i) => i.file === `apps/${app}.yml`));
  if (hasErrors(issues)) {
    throw new InvalidInputError(`el registro resultante no es válido:\n${issues.filter((i) => i.level === 'error').map(formatIssue).join('\n')}`);
  }
  return { server: model.server, apps: built.apps, issues: [...model.issues.filter((i) => i.file !== `apps/${app}.yml`), ...issues], sources };
}

export function validateRegistryText(model: ConfigModel, app: string, text: string | null): void {
  modelWithRegistry(model, app, text);
}

export async function writeRegistry(sys: Sys, model: ConfigModel, app: string, doc: Document | string): Promise<boolean> {
  const text = typeof doc === 'string' ? doc : String(doc);
  validateRegistryText(model, app, text);
  return writeFile(sys, sys.paths.appFile(app), text, { mode: 0o644 });
}

export async function deleteRegistry(sys: Sys, app: string): Promise<boolean> {
  return remove(sys, sys.paths.appFile(app));
}

export async function writeServerDoc(sys: Sys, doc: Document): Promise<boolean> {
  const text = String(doc);
  const r = parseServerYaml('server.yml', text);
  if (!r.server) throw new InvalidInputError(`server.yml no sería válido:\n${r.issues.map(formatIssue).join('\n')}`);
  return writeFile(sys, sys.paths.serverYml, text, { mode: 0o644 });
}

export function envBlock(doc: Document, env: string): Record<string, unknown> | undefined {
  const node = doc.getIn(['environments', env], true);
  if (node === undefined) return undefined;
  return isMap(node) ? (node.toJSON() as Record<string, unknown>) : {};
}
