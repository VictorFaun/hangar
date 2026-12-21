/** Carga y valida server.yml y el registro de apps, y arma el modelo resuelto. */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { NotFoundError, InvalidInputError } from '../errors';
import { RE, formatRef, type Paths, type Ref } from '../naming';
import { migrateData } from '../schema-version';
import { resolveRegistry, DEFAULTS, type RegistryInput } from './resolve';
import { panelAccess } from '../panel/access';
import { validateSchema } from './schema';
import { formatIssue, parseYaml, type ConfigIssue, type YamlSource } from './source';
import { isProject, type RawProject, type RawRegistry, type ResolvedApp, type ResolvedEnv, type ServerConfig } from './types';

export interface ConfigModel {
  server: ServerConfig;
  apps: Map<string, ResolvedApp>;
  issues: ConfigIssue[];
  /** Fuentes YAML, por nombre de app, para herramientas que editan el registro. */
  sources: Map<string, YamlSource>;
}

export function hasErrors(issues: ConfigIssue[]): boolean {
  return issues.some((i) => i.level === 'error');
}

function displayName(paths: Paths, file: string): string {
  const rel = path.relative(paths.etc, file);
  return rel.startsWith('..') ? file : rel.split(path.sep).join('/');
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Valida y migra en memoria un server.yml ya leído. */
export function parseServerYaml(file: string, text: string): { server?: ServerConfig; source?: YamlSource; issues: ConfigIssue[] } {
  const { source, issues } = parseYaml(file, text);
  if (!source) return { issues };
  let data = source.data;
  try {
    data = migrateData('server', data as Record<string, unknown>, file).data;
  } catch (err) {
    return { issues: [...issues, { level: 'error', file, message: (err as Error).message }] };
  }
  const schemaIssues = validateSchema('server', source, data);
  return { ...(schemaIssues.length === 0 ? { server: data as ServerConfig } : {}), source, issues: [...issues, ...schemaIssues] };
}

/** Valida y migra en memoria un registro ya leído. */
export function parseRegistryYaml(file: string, text: string, expectedName?: string): { input?: RegistryInput; issues: ConfigIssue[] } {
  const { source, issues } = parseYaml(file, text);
  if (!source) return { issues };
  if (source.data === null || typeof source.data !== 'object' || Array.isArray(source.data)) {
    return { issues: [...issues, { level: 'error', file, message: 'el archivo debe ser un bloque (mapa) YAML' }] };
  }
  let data: RawRegistry;
  try {
    data = migrateData('app', source.data as RawRegistry, file).data;
  } catch (err) {
    return { issues: [...issues, { level: 'error', file, message: (err as Error).message }] };
  }
  const project = isProject(data);
  // En proyectos, las claves de un entorno que no son campos se validan como componentes;
  // las que no son componentes las reporta resolve como "campo desconocido".
  const skip: (string | number)[][] = [];
  if (project) {
    const comps = Object.keys((data as RawProject).components ?? {});
    for (const [env, block] of Object.entries(data.environments ?? {})) {
      if (block && typeof block === 'object') {
        for (const key of Object.keys(block)) {
          if (!comps.includes(key) && !isProjectEnvField(key)) skip.push(['environments', env, key]);
        }
      }
    }
  }
  const schemaIssues = validateSchema(project ? 'project' : 'app', source, data, skip);
  const all = [...issues, ...schemaIssues];
  if (expectedName !== undefined && typeof data.name === 'string' && data.name !== expectedName) {
    all.push(source.issue('error', ['name'], `el nombre "${data.name}" no coincide con el archivo (${expectedName}.yml)`));
  }
  if (schemaIssues.some((i) => i.level === 'error')) return { issues: all };
  return { input: { file, source, raw: data }, issues: all };
}

const PROJECT_ENV_FIELDS = new Set([
  'domains',
  'aliases',
  'redirect_aliases',
  'redirect_except',
  'branch',
  'deploy',
  'protected',
  'enabled',
  'port',
  'instances',
  'memory_limit',
  'database',
  'vars',
  'public_config',
  'nginx',
  'backups',
  'reset',
  'keep_releases',
  'migrations',
]);

function isProjectEnvField(key: string): boolean {
  return PROJECT_ENV_FIELDS.has(key);
}

/** Lee server.yml y todos los registros, valida y resuelve. Nunca lanza por errores de configuración: los devuelve. */
export async function loadConfig(paths: Paths): Promise<ConfigModel> {
  const issues: ConfigIssue[] = [];
  const sources = new Map<string, YamlSource>();

  const serverText = await readText(paths.serverYml);
  let server: ServerConfig | undefined;
  if (serverText === undefined) {
    issues.push({ level: 'error', file: displayName(paths, paths.serverYml), message: 'no existe server.yml' });
  } else {
    const r = parseServerYaml(displayName(paths, paths.serverYml), serverText);
    issues.push(...r.issues);
    server = r.server;
  }

  let files: string[] = [];
  try {
    files = (await readdir(paths.appsDir)).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  const inputs: RegistryInput[] = [];
  for (const f of files) {
    const full = path.join(paths.appsDir, f);
    const display = displayName(paths, full);
    const base = f.replace(/\.ya?ml$/, '');
    if (f.endsWith('.yaml')) {
      issues.push({ level: 'error', file: display, message: 'usa la extensión .yml' });
      continue;
    }
    if (!RE.name.test(base)) {
      issues.push({ level: 'error', file: display, message: `nombre de archivo inválido: "${base}"` });
      continue;
    }
    const text = (await readText(full)) ?? '';
    const r = parseRegistryYaml(display, text, base);
    issues.push(...r.issues);
    if (r.input) {
      inputs.push(r.input);
      if (r.input.source) sources.set(base, r.input.source);
    }
  }

  const fallbackServer: ServerConfig = server ?? { schema_version: 1, server: { name: 'servidor', admin_user: 'admin', email: 'x@x.x', timezone: 'UTC' } };
  const model = buildModel(fallbackServer, inputs);
  issues.push(...model.issues);
  if (server) issues.push(...panelIssues(server, model.apps, displayName(paths, paths.serverYml)));
  return { server: fallbackServer, apps: model.apps, issues: dedupe(issues), sources };
}

function dedupe(issues: ConfigIssue[]): ConfigIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = formatIssue(i);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Resuelve todos los registros y hace las validaciones entre apps. */
export function buildModel(server: ServerConfig, inputs: RegistryInput[]): { apps: Map<string, ResolvedApp>; issues: ConfigIssue[] } {
  const issues: ConfigIssue[] = [];
  const apps = new Map<string, ResolvedApp>();
  for (const input of inputs) {
    const r = resolveRegistry(input, server);
    issues.push(...r.issues);
    if (r.app) apps.set(r.app.name, r.app);
  }
  issues.push(...crossCheck(apps, inputs));
  return { apps, issues };
}

/** `panel:` de server.yml: modo de acceso completo y un dominio que ninguna app use (D-098). */
function panelIssues(server: ServerConfig, apps: Map<string, ResolvedApp>, file: string): ConfigIssue[] {
  const r = panelAccess(server);
  const issues: ConfigIssue[] = r.issues.map((message) => ({ level: 'error', file, field: 'panel', message }));
  const domain = r.access?.domain;
  if (domain) {
    for (const app of apps.values()) {
      for (const u of app.units) {
        if (u.domain === domain || u.aliases.includes(domain)) issues.push({ level: 'error', file, field: 'panel.domain', message: `el dominio ${domain} ya lo usa ${u.ref}` });
      }
    }
  }
  return issues;
}

function crossCheck(apps: Map<string, ResolvedApp>, inputs: RegistryInput[]): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const sourceOf = (file: string) => inputs.find((i) => i.file === file)?.source;
  const at = (u: ResolvedEnv, field: (string | number)[], message: string): ConfigIssue => {
    const src = sourceOf(u.file);
    return src ? src.issue('error', field, message) : { level: 'error', file: u.file, field: field.join('.'), message };
  };

  const units = new Map<string, string>();
  const domains = new Map<string, string>();
  const ports = new Map<number, string>();
  const databases = new Map<string, string>();

  for (const app of apps.values()) {
    for (const u of app.units) {
      const envPath = ['environments', u.env];
      // Unidades: una app "clinica-api" choca con el componente api del proyecto "clinica".
      const owner = units.get(u.vhost);
      if (owner && owner !== u.ref) issues.push(at(u, envPath, `el nombre ${u.vhost} ya lo usa ${owner}`));
      units.set(u.vhost, u.ref);

      for (const d of [u.domain, ...u.aliases]) {
        if (!d) continue;
        const prev = domains.get(d);
        if (prev && prev !== u.ref) issues.push(at(u, envPath, `dominio repetido: ${d} ya lo usa ${prev}`));
        else if (prev === u.ref && d !== u.domain) issues.push(at(u, [...envPath, 'aliases'], `el alias ${d} repite el dominio principal`));
        domains.set(d, u.ref);
      }
      if (u.type === 'api' && typeof u.port === 'number') {
        const prev = ports.get(u.port);
        if (prev) issues.push(at(u, [...envPath, 'port'], `puerto repetido: ${u.port} ya lo usa ${prev}`));
        ports.set(u.port, u.ref);
      }
      if (u.type === 'api' && u.database) {
        const prev = databases.get(u.database);
        if (prev) issues.push(at(u, [...envPath, 'database'], `base repetida: ${u.database} ya la usa ${prev}`));
        databases.set(u.database, u.ref);
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Búsqueda de unidades por referencia
// ---------------------------------------------------------------------------

/** Orden de los componentes al actuar sobre un proyecto entero: primero APIs, después webs. */
export function orderUnits(units: ResolvedEnv[]): ResolvedEnv[] {
  return [...units].sort((a, b) => (a.type === b.type ? 0 : a.type === 'api' ? -1 : 1));
}

export function getApp(model: ConfigModel, name: string): ResolvedApp {
  const app = model.apps.get(name);
  if (!app) throw new NotFoundError(`no existe la app o proyecto "${name}" en el registro`);
  return app;
}

/**
 * Unidades que nombra una referencia. Sin entorno usa `defaultEnv` (prod en comandos de lectura).
 * En un proyecto sin componente devuelve todos sus componentes: primero APIs, después webs.
 */
export function findUnits(model: ConfigModel, ref: Ref, defaultEnv?: string): ResolvedEnv[] {
  const app = getApp(model, ref.app);
  const env = ref.env ?? defaultEnv;
  if (!env) throw new InvalidInputError(`falta el entorno en "${formatRef(ref)}"`);
  if (!app.envNames.includes(env)) throw new NotFoundError(`"${ref.app}" no tiene el entorno "${env}"`);
  if (ref.component !== undefined) {
    if (!app.isProject) throw new InvalidInputError(`"${ref.app}" es una app sola: no tiene componentes`);
    if (!app.components.includes(ref.component)) throw new NotFoundError(`el proyecto "${ref.app}" no tiene el componente "${ref.component}"`);
  }
  const units = app.units.filter((u) => u.env === env && (ref.component === undefined || u.component === ref.component));
  return orderUnits(units);
}

/** Una sola unidad (exige componente en proyectos). */
export function findUnit(model: ConfigModel, ref: Ref, defaultEnv?: string): ResolvedEnv {
  const app = getApp(model, ref.app);
  if (app.isProject && ref.component === undefined) {
    throw new InvalidInputError(`"${ref.app}" es un proyecto: indica el componente (${app.components.map((c) => `${ref.app}/${c}`).join(', ')})`);
  }
  const units = findUnits(model, ref, defaultEnv);
  return units[0]!;
}

export function portRange(server: ServerConfig): [number, number] {
  return server.ports?.range ?? DEFAULTS.port_range;
}
