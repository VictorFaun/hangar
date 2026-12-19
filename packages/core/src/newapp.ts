/**
 * `hangar new` y `hangar edit` (plan 1.3): crear el registro de una app sola o de un proyecto
 * web + API (D-085) y editar un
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
import { foreignAppDir, foreignDatabase, freeDatabaseName, suggestAppName } from './ownership';
import { readState, type State } from './state';
import type { Sys } from './sys';

export interface NewEnvSpec {
  name: string;
  /** Dominio de la app; en un proyecto, el de la web. */
  domain: string;
  /** Solo proyectos con routing subdomains: dominio de la API. Por defecto api.<dominio de la web>. */
  apiDomain?: string;
  /** Rama que despliega en el entorno. Sin rama, el entorno es de deploy manual. */
  branch?: string;
  /** Base de datos (solo api). Por defecto <app> o <app>_<entorno>, con _ en vez de -. */
  database?: string;
}

export interface NewAppSpec {
  name: string;
  /** `project`: un componente api y uno web (static) que se despliegan juntos. */
  type: 'api' | 'static' | 'project';
  /** Repo de la app; en un proyecto, el de la API. */
  repo: string;
  /** Solo proyectos: repo de la web. Por defecto el mismo (monorepo). */
  webRepo?: string;
  /** Solo proyectos: la API en su propio dominio (subdomains) o bajo /api de la web (same-domain). */
  routing?: 'subdomains' | 'same-domain';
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

/**
 * Dominio por defecto de la API de un proyecto, como los que genera base_domain: api.tienda.cl
 * para tienda.cl (o www.tienda.cl) y qa-api.tienda.cl para qa.tienda.cl en el entorno qa.
 */
export function defaultApiDomain(webDomain: string, env = 'prod'): string {
  const web = webDomain.replace(/^www\./, '');
  if (env !== 'prod' && web.startsWith(`${env}.`)) return `${env}-api.${web.slice(env.length + 1)}`;
  return `api.${web}`;
}

/** Valida la especificación y arma el YAML del registro (con comentarios de ayuda). */
export function renderNewApp(spec: NewAppSpec): string {
  assertName(spec.name, 'nombre de app');
  if (spec.type !== 'api' && spec.type !== 'static' && spec.type !== 'project') throw new InvalidInputError(`tipo inválido: "${String(spec.type)}" (api, static o project)`);
  if (!RE.repo.test(spec.repo)) throw new InvalidInputError(`repo inválido: "${spec.repo}" (usa <owner>/<repo>)`);
  const project = spec.type === 'project';
  if (!project && (spec.webRepo !== undefined || spec.routing !== undefined)) throw new InvalidInputError('--web-repo y --routing son solo para proyectos (--type project)');
  if (spec.webRepo !== undefined && !RE.repo.test(spec.webRepo)) throw new InvalidInputError(`repo de la web inválido: "${spec.webRepo}" (usa <owner>/<repo>)`);
  const routing = spec.routing ?? 'subdomains';
  if (routing !== 'subdomains' && routing !== 'same-domain') throw new InvalidInputError(`routing inválido: "${String(spec.routing)}" (subdomains o same-domain)`);
  if (spec.environments.length === 0) throw new InvalidInputError('indica al menos un entorno');
  const seen = new Set<string>();
  for (const e of spec.environments) {
    assertName(e.name, 'nombre de entorno');
    if (seen.has(e.name)) throw new InvalidInputError(`el entorno ${e.name} está repetido`);
    seen.add(e.name);
    if (!RE.hostname.test(e.domain)) throw new InvalidInputError(`dominio inválido para ${e.name}: "${e.domain}"`);
    if (e.apiDomain !== undefined) {
      if (!project || routing === 'same-domain') throw new InvalidInputError(`el dominio de la API (${e.name}) es solo para proyectos con routing subdomains`);
      if (!RE.hostname.test(e.apiDomain)) throw new InvalidInputError(`dominio de la API inválido para ${e.name}: "${e.apiDomain}"`);
    }
    if (e.branch !== undefined && (!RE.branch.test(e.branch) || e.branch.includes('..'))) throw new InvalidInputError(`rama inválida para ${e.name}: "${e.branch}"`);
    if (e.database !== undefined && !RE.database.test(e.database)) throw new InvalidInputError(`base inválida para ${e.name}: "${e.database}"`);
  }
  const hasApi = spec.type === 'api' || project;
  const migrations = hasApi ? (spec.migrations ?? 'none') : 'none';
  if (migrations === 'command' && !spec.migrationsCommand?.trim()) throw new InvalidInputError('migrations command necesita el comando (por ejemplo "npm run migrate")');
  if (spec.migrationsCommand && /[\n\r]/.test(spec.migrationsCommand)) throw new InvalidInputError('el comando de migraciones debe ser una sola línea');

  if (project) return renderProject(spec, routing, migrations);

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

/** Proyecto web + API (plan 1.4): componentes `api` y `web`, la web recibe la URL de la API. */
function renderProject(spec: NewAppSpec, routing: 'subdomains' | 'same-domain', migrations: 'none' | 'sql' | 'command'): string {
  const sameDomain = routing === 'same-domain';
  const lines = [
    `# Proyecto ${spec.name} (web + API). Creado con "hangar new"; cámbialo con "hangar edit ${spec.name}".`,
    '# Todos los campos: docs/uso.md, secciones "El registro de una app" y "Proyectos".',
    `schema_version: ${SCHEMA_VERSION.app}`,
    `name: ${spec.name}`,
  ];
  if (sameDomain) lines.push('routing: same-domain                # la API se sirve bajo /api del dominio de la web');
  lines.push('components:', '  api:', '    type: api', `    repo: ${spec.repo}`, '    healthcheck: /health');
  if (migrations === 'sql') lines.push('    migrations:', '      tool: sql');
  if (migrations === 'command') lines.push('    migrations:', '      tool: command', `      command: ${yamlString(spec.migrationsCommand!.trim())}`);
  if (!sameDomain) lines.push('    nginx:', '      cors_origins: auto          # el dominio de la web del mismo entorno');
  lines.push('  web:', '    type: static', `    repo: ${spec.webRepo ?? spec.repo}`, '    public_config:', '      apiUrl: ${api.url}           # la URL de la API del mismo entorno');
  lines.push('environments:');
  for (const e of spec.environments) {
    lines.push(`  ${e.name}:`);
    lines.push(e.branch ? `    branch: ${yamlString(e.branch)}` : '    deploy: manual');
    lines.push(`    database: ${e.database ?? defaultDatabase(spec.name, e.name)}`);
    lines.push('    domains:', `      web: ${e.domain}`);
    if (!sameDomain) lines.push(`      api: ${e.apiDomain ?? defaultApiDomain(e.domain, e.name)}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Por qué una base no sirve para una app nueva, o undefined si está libre (D-099): ya la usa otra
 * app del registro u otro entorno de la misma app, o ya existe en MySQL (o sus usuarios) fuera de hangar.
 */
export async function databaseConflict(sys: Sys, model: ConfigModel, state: State, database: string, taken: Map<string, string> = new Map()): Promise<string | undefined> {
  const sibling = taken.get(database);
  if (sibling) return `la usa también el entorno ${sibling}`;
  for (const a of model.apps.values()) for (const u of a.units) if (u.database === database) return `la usa ${u.ref}`;
  let foreign: Awaited<ReturnType<typeof foreignDatabase>>;
  try {
    foreign = await foreignDatabase(sys, state, database);
  } catch {
    return undefined;
  }
  if (foreign?.database) return 'ya existe en MySQL';
  if (foreign && foreign.users.length > 0) return `ya existen en MySQL los usuarios ${foreign.users.join(', ')}`;
  return undefined;
}

/**
 * Revisa que los nombres de una app nueva no choquen con lo que ya hay en el servidor (D-099).
 * La carpeta /srv/hangar/apps/<app> de otra app, o una base que ya existe, detienen el comando con
 * un aviso para elegir otro nombre (hangar no lo cambia por su cuenta).
 */
export async function checkNewAppNames(sys: Sys, model: ConfigModel, spec: NewAppSpec): Promise<void> {
  const state = await readState(sys);
  const dir = await foreignAppDir(sys, state, spec.name);
  if (dir) {
    throw new ForbiddenError(`${dir} ya existe y no es de hangar: para no tocar esa app, usa otro nombre (por ejemplo ${await suggestAppName(sys, model, state, spec.name)})`);
  }
  if (spec.type === 'static') return;
  const taken = new Map<string, string>();
  const problems: string[] = [];
  for (const e of spec.environments) {
    const database = e.database ?? defaultDatabase(spec.name, e.name);
    const why = await databaseConflict(sys, model, state, database, taken);
    taken.set(database, e.name);
    if (why) {
      const suggestion = await freeDatabaseName(sys, model, state, database, new Set(taken.keys()));
      problems.push(`  - ${e.name}: la base ${database} no se puede usar (${why}). Elige otro nombre, por ejemplo ${suggestion} (--database ${e.name}=${suggestion})`);
    }
  }
  if (problems.length > 0) throw new InvalidInputError(`hay que elegir otro nombre de base de datos:\n${problems.join('\n')}`);
}

/** `hangar new`: escribe /etc/hangar/apps/<app>.yml. No pisa un registro existente. */
export async function newApp(sys: Sys, model: ConfigModel, input: NewAppSpec): Promise<NewAppResult> {
  const file = sys.paths.appFile(input.name);
  if (model.apps.has(input.name) || (await exists(file))) throw new ForbiddenError(`ya existe el registro de "${input.name}": cámbialo con hangar edit ${input.name}`);
  const spec = input;
  renderNewApp(spec);
  await checkNewAppNames(sys, model, spec);
  const text = renderNewApp(spec);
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
