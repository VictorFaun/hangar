/**
 * `hangar new` y `hangar edit` (plan 1.3): crear el registro de una app sola y editar un
 * registro existente. Todo texto se valida junto con el resto del registro antes de escribirse
 * (dominios, puertos y bases repetidas), y cada cambio queda en el git de /etc/hangar.
 */
import { audited } from './audit';
import type { ConfigModel } from './config/load';
import { ForbiddenError, InvalidInputError, NotFoundError } from './errors';
import { exists, readText } from './fsx';
import { commitEtc } from './gitconfig';
import { assertName, RE } from './naming';
import { validateRegistryText, writeRegistry } from './registry';
import { SCHEMA_VERSION } from './schema-version';
import type { Sys } from './sys';

export interface NewEnvSpec {
  name: string;
  domain: string;
  /** Rama que despliega en el entorno. Sin rama, el entorno es de deploy manual. */
  branch?: string;
  /** Base de datos (solo api). Por defecto <app> o <app>_<entorno>, con _ en vez de -. */
  database?: string;
}

export interface NewAppSpec {
  name: string;
  type: 'api' | 'static';
  repo: string;
  environments: NewEnvSpec[];
  /** Solo api: sin migraciones, archivos SQL o un comando propio. */
  migrations?: 'none' | 'sql' | 'command';
  /** Con migrations: command. */
  migrationsCommand?: string;
}

export interface NewAppResult {
  app: string;
  file: string;
  text: string;
  changed: boolean;
}

/** Base por defecto: el nombre de la app con _ y, fuera de prod, el entorno como sufijo. */
export function defaultDatabase(app: string, env: string): string {
  const base = app.replaceAll('-', '_');
  return env === 'prod' ? base : `${base}_${env.replaceAll('-', '_')}`;
}

const yamlString = (s: string) => (/^[A-Za-z0-9_./@:-]+$/.test(s) && !/^(true|false|null|yes|no|on|off|~)$/i.test(s) ? s : JSON.stringify(s));

/** Valida la especificación y arma el YAML del registro (con comentarios de ayuda). */
export function renderNewApp(spec: NewAppSpec): string {
  assertName(spec.name, 'nombre de app');
  if (spec.type !== 'api' && spec.type !== 'static') throw new InvalidInputError(`tipo inválido: "${String(spec.type)}" (api o static)`);
  if (!RE.repo.test(spec.repo)) throw new InvalidInputError(`repo inválido: "${spec.repo}" (usa <owner>/<repo>)`);
  if (spec.environments.length === 0) throw new InvalidInputError('indica al menos un entorno');
  const seen = new Set<string>();
  for (const e of spec.environments) {
    assertName(e.name, 'nombre de entorno');
    if (seen.has(e.name)) throw new InvalidInputError(`el entorno ${e.name} está repetido`);
    seen.add(e.name);
    if (!RE.hostname.test(e.domain)) throw new InvalidInputError(`dominio inválido para ${e.name}: "${e.domain}"`);
    if (e.branch !== undefined && (!RE.branch.test(e.branch) || e.branch.includes('..'))) throw new InvalidInputError(`rama inválida para ${e.name}: "${e.branch}"`);
    if (e.database !== undefined && !RE.database.test(e.database)) throw new InvalidInputError(`base inválida para ${e.name}: "${e.database}"`);
  }
  const migrations = spec.type === 'api' ? (spec.migrations ?? 'none') : 'none';
  if (migrations === 'command' && !spec.migrationsCommand?.trim()) throw new InvalidInputError('migrations command necesita el comando (por ejemplo "npm run migrate")');
  if (spec.migrationsCommand && /[\n\r]/.test(spec.migrationsCommand)) throw new InvalidInputError('el comando de migraciones debe ser una sola línea');

  const lines = [
    `# Registro de ${spec.name}. Creado con "hangar new"; cámbialo con "hangar edit ${spec.name}".`,
    '# Todos los campos: docs/uso.md, sección "El registro de una app".',
    `schema_version: ${SCHEMA_VERSION.app}`,
    `name: ${spec.name}`,
    `type: ${spec.type}`,
    `repo: ${spec.repo}`,
  ];
  if (spec.type === 'api') {
    lines.push('healthcheck: /health');
    if (migrations === 'sql') lines.push('migrations:', '  tool: sql');
    if (migrations === 'command') lines.push('migrations:', '  tool: command', `  command: ${yamlString(spec.migrationsCommand!.trim())}`);
  }
  lines.push('environments:');
  for (const e of spec.environments) {
    lines.push(`  ${e.name}:`, `    domain: ${e.domain}`);
    lines.push(e.branch ? `    branch: ${yamlString(e.branch)}` : '    deploy: manual');
    if (spec.type === 'api') lines.push(`    database: ${e.database ?? defaultDatabase(spec.name, e.name)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** `hangar new`: escribe /etc/hangar/apps/<app>.yml. No pisa un registro existente. */
export async function newApp(sys: Sys, model: ConfigModel, spec: NewAppSpec): Promise<NewAppResult> {
  const text = renderNewApp(spec);
  const file = sys.paths.appFile(spec.name);
  if (model.apps.has(spec.name) || (await exists(file))) throw new ForbiddenError(`ya existe el registro de "${spec.name}": cámbialo con hangar edit ${spec.name}`);
  validateRegistryText(model, spec.name, text);
  return audited(sys, 'new', { app: spec.name, type: spec.type, repo: spec.repo, envs: spec.environments.map((e) => e.name) }, async () => {
    const changed = await writeRegistry(sys, model, spec.name, text);
    await commitEtc(sys, `hangar: nueva app ${spec.name}`);
    return { app: spec.name, file, text, changed };
  });
}

/** Texto actual del registro de una app o proyecto (para abrirlo en el editor). */
export async function registryText(sys: Sys, app: string): Promise<string> {
  assertName(app, 'nombre de app');
  const text = await readText(sys.paths.appFile(app));
  if (text === undefined) throw new NotFoundError(`no existe el registro de "${app}" (créalo con hangar new ${app})`);
  return text;
}

export interface EditResult {
  app: string;
  changed: boolean;
}

/**
 * `hangar edit`: guarda el texto editado si es válido junto con el resto del registro.
 * El nombre no se puede cambiar (la validación exige que coincida con el archivo).
 */
export async function saveRegistryEdit(sys: Sys, model: ConfigModel, app: string, text: string): Promise<EditResult> {
  const before = await registryText(sys, app);
  if (text === before) return { app, changed: false };
  validateRegistryText(model, app, text);
  return audited(sys, 'edit', { app }, async () => {
    const changed = await writeRegistry(sys, model, app, text);
    await commitEtc(sys, `hangar: registro de ${app} editado`);
    return { app, changed };
  });
}
