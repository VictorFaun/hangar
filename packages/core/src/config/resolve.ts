/**
 * Resolución de la configuración (especificación, sección 3): herencia por capas,
 * dominios con base_domain, routing same-domain, referencias ${comp.url} y cors_origins: auto.
 */
import { unitName, vhostName, formatRef } from '../naming';
import type { ConfigIssue, PathSeg, YamlSource } from './source';
import {
  isProject,
  type ApiMount,
  type NginxSettings,
  type RawApp,
  type RawCi,
  type RawEnvSettings,
  type RawProject,
  type RawRegistry,
  type ResolvedApp,
  type ResolvedEnv,
  type ServerConfig,
  type UnitType,
} from './types';

/** Campos de entorno conocidos (los demás, en un entorno de proyecto, son bloques de componente). */
export const ENV_FIELDS = [
  'aliases',
  'redirect_aliases',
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
] as const;

const PROJECT_ENV_ONLY = ['domains'] as const;

/**
 * Nombres que un componente no puede usar (D-085): los campos de entorno, porque en un
 * entorno de proyecto las demás claves son bloques de componente, y las rutas del panel
 * que siguen al entorno (`/api/apps/<app>/<env>/deploys`, `.../logs`).
 */
export const RESERVED_COMPONENTS: readonly string[] = [...ENV_FIELDS, ...PROJECT_ENV_ONLY, 'deploys', 'logs'];

export const DEFAULTS = {
  node: '24',
  healthcheck: '/health',
  spa: true,
  public_config_path: 'assets/config.json',
  instances: 1,
  memory_limit: '300M',
  keep_releases: 5,
  port_range: [3001, 3999] as [number, number],
  api_path: '/api',
  nginx: {
    max_body_size: '10m',
    proxy_timeout: '60s',
    rate_limit_burst: 20,
  },
  backups: { keep_daily: 7, keep_weekly: 4, hour: '03:00' },
  migrations_timeout: '300s',
  migrations_dir: 'migrations',
  reset_hour: '04:00',
};

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Fusión de capas: los mapas se fusionan clave por clave; listas y escalares se reemplazan. */
export function mergeLayers(...layers: (Obj | undefined | null)[]): Obj {
  const out: Obj = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (v === undefined) continue;
      const prev = out[k];
      if (isPlainObject(prev) && isPlainObject(v)) out[k] = mergeLayers(prev, v);
      else if (isPlainObject(v)) out[k] = mergeLayers(v);
      else if (Array.isArray(v)) out[k] = [...v];
      else out[k] = v;
    }
  }
  return out;
}

function pick(obj: Obj | undefined | null, keys: readonly string[]): Obj {
  const out: Obj = {};
  if (!obj) return out;
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

export interface RegistryInput {
  file: string;
  source?: YamlSource;
  raw: RawRegistry;
}

interface Ctx {
  file: string;
  source?: YamlSource;
  issues: ConfigIssue[];
}

function issue(ctx: Ctx, level: 'error' | 'warning', path: PathSeg[], message: string, key = false): void {
  if (ctx.source) ctx.issues.push(ctx.source.issue(level, path, message, key));
  else ctx.issues.push({ level, file: ctx.file, field: path.join('.'), message });
}

/** Valores por defecto de hangar para un entorno (capa 1). */
function hangarDefaults(env: string, type: UnitType): Obj {
  const isProd = env === 'prod';
  return {
    aliases: [],
    redirect_aliases: true,
    deploy: 'auto',
    protected: isProd,
    enabled: true,
    port: 'auto',
    instances: DEFAULTS.instances,
    memory_limit: DEFAULTS.memory_limit,
    vars: {},
    keep_releases: DEFAULTS.keep_releases,
    backups: { daily: isProd, keep_daily: DEFAULTS.backups.keep_daily, keep_weekly: DEFAULTS.backups.keep_weekly },
    nginx: {
      max_body_size: DEFAULTS.nginx.max_body_size,
      proxy_timeout: DEFAULTS.nginx.proxy_timeout,
      rate_limit_burst: DEFAULTS.nginx.rate_limit_burst,
      cors_origins: [],
      basic_auth: false,
      allow_ips: [],
      websockets: true,
      headers: {},
      redirects: {},
      cache_static: type === 'static',
      noindex: !isProd,
      locations: {},
    },
    migrations: { tool: 'none', auto: true, timeout: DEFAULTS.migrations_timeout, dir: DEFAULTS.migrations_dir },
  };
}

/** Capa 2: bloques nginx y backups de server.yml. */
function serverLayer(server: ServerConfig | undefined): Obj {
  const out: Obj = {};
  if (server?.nginx) out.nginx = { ...server.nginx };
  if (server?.backups) out.backups = pick(server.backups as Obj, ['keep_daily', 'keep_weekly']);
  return out;
}

/** Dominio generado con base_domain (especificación, sección 3). */
export function generatedDomain(base: string, env: string, component: string, hasWeb: boolean): string {
  const webStyle = hasWeb && component === 'web';
  if (env === 'prod') return webStyle ? base : `${component}.${base}`;
  return webStyle ? `${env}.${base}` : `${env}-${component}.${base}`;
}

const REF = /\$\{([^}]*)\}/g;

/** Resuelve `${comp.url}`, `${comp.domain}` y `${env.name}` dentro de un texto. */
function resolveRefsInString(
  value: string,
  env: string,
  components: Map<string, { url?: string; domain?: string }>,
  onError: (msg: string) => void,
): string {
  return value.replace(REF, (whole, inner: string) => {
    if (inner === 'env.name') return env;
    const m = /^([a-z][a-z0-9]{0,15})\.(url|domain)$/.exec(inner);
    if (!m) {
      onError(`referencia inválida ${whole} (usa \${componente.url}, \${componente.domain} o \${env.name})`);
      return whole;
    }
    const comp = components.get(m[1]!);
    if (!comp) {
      onError(`referencia a un componente inexistente: ${whole}`);
      return whole;
    }
    const v = m[2] === 'url' ? comp.url : comp.domain;
    if (v === undefined) {
      onError(`el componente "${m[1]}" no tiene ${m[2] === 'url' ? 'URL' : 'dominio'} en este entorno: ${whole}`);
      return whole;
    }
    return v;
  });
}

function resolveRefsDeep(value: unknown, fn: (s: string, path: PathSeg[]) => string, path: PathSeg[] = []): unknown {
  if (typeof value === 'string') return fn(value, path);
  if (Array.isArray(value)) return value.map((v, i) => resolveRefsDeep(v, fn, [...path, i]));
  if (isPlainObject(value)) {
    const out: Obj = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveRefsDeep(v, fn, [...path, k]);
    return out;
  }
  return value;
}

interface UnitDraft {
  component?: string;
  type: UnitType;
  unitFields: Obj;
  settings: Obj;
  /** Ruta en el YAML del bloque del entorno, para ubicar errores. */
  envPath: PathSeg[];
  ownDomain?: string;
  mountPath?: string;
}

/** Resuelve un archivo de registro completo. */
export function resolveRegistry(input: RegistryInput, server?: ServerConfig): { app?: ResolvedApp; issues: ConfigIssue[] } {
  const ctx: Ctx = { file: input.file, ...(input.source ? { source: input.source } : {}), issues: [] };
  const raw = input.raw;
  const app = isProject(raw) ? resolveProject(raw, input, server, ctx) : resolveSingleApp(raw as RawApp, input, server, ctx);
  return { ...(app ? { app } : {}), issues: ctx.issues };
}

const UNIT_FIELDS = ['type', 'repo', 'node', 'ci', 'healthcheck', 'spa', 'public_config_path', 'migrations', 'data'] as const;

function resolveSingleApp(raw: RawApp, input: RegistryInput, server: ServerConfig | undefined, ctx: Ctx): ResolvedApp {
  const units: ResolvedEnv[] = [];
  const envNames = Object.keys(raw.environments ?? {});
  const unitFields = pick(raw as unknown as Obj, UNIT_FIELDS);
  for (const env of envNames) {
    const envBlock = (raw.environments[env] ?? {}) as Obj;
    const settings = mergeLayers(
      hangarDefaults(env, raw.type),
      serverLayer(server),
      raw.defaults as Obj | undefined,
      { migrations: raw.migrations },
      pick(envBlock, ENV_FIELDS),
    );
    const draft: UnitDraft = {
      type: raw.type,
      unitFields,
      settings,
      envPath: ['environments', env],
      ...(typeof envBlock.domain === 'string' ? { ownDomain: envBlock.domain } : {}),
    };
    const comps = new Map<string, { url?: string; domain?: string }>();
    units.push(finishUnit(raw.name, undefined, env, draft, comps, [], ctx, false));
  }
  return { name: raw.name, file: input.file, isProject: false, routing: 'subdomains', components: [], envNames, units };
}

function resolveProject(raw: RawProject, input: RegistryInput, server: ServerConfig | undefined, ctx: Ctx): ResolvedApp {
  const components = Object.keys(raw.components ?? {});
  const envNames = Object.keys(raw.environments ?? {});
  const routing = raw.routing ?? 'subdomains';
  const hasWeb = components.includes('web');
  const apiComponents = components.filter((c) => raw.components[c]!.type === 'api');
  const units: ResolvedEnv[] = [];

  for (const c of components) {
    if (RESERVED_COMPONENTS.includes(c)) issue(ctx, 'error', ['components', c], `"${c}" es un nombre reservado: elige otro nombre para el componente`);
  }

  if (routing === 'same-domain') {
    if (!hasWeb) issue(ctx, 'error', ['routing'], 'routing: same-domain necesita un componente llamado "web"');
    else if (raw.components.web!.type !== 'static') issue(ctx, 'error', ['components', 'web', 'type'], 'con routing: same-domain el componente "web" debe ser de tipo static');
    if (apiComponents.length > 1) {
      for (const c of apiComponents) {
        if (!raw.components[c]!.path) issue(ctx, 'error', ['components', c], `con más de una API y routing: same-domain, el componente "${c}" necesita su propio "path"`);
      }
    }
    const paths = new Map<string, string>();
    for (const c of apiComponents) {
      const p = raw.components[c]!.path ?? raw.api_path ?? DEFAULTS.api_path;
      const other = paths.get(p);
      if (other) issue(ctx, 'error', ['components', c, 'path'], `la ruta ${p} ya la usa el componente "${other}"`);
      paths.set(p, c);
    }
  } else if (raw.api_path !== undefined) {
    issue(ctx, 'warning', ['api_path'], 'api_path solo se usa con routing: same-domain');
  }

  for (const env of envNames) {
    const envBlock = (raw.environments[env] ?? {}) as Obj;
    // Claves del entorno que no son campos ni componentes: campo desconocido.
    for (const key of Object.keys(envBlock)) {
      if ((ENV_FIELDS as readonly string[]).includes(key) || (PROJECT_ENV_ONLY as readonly string[]).includes(key)) continue;
      if (!components.includes(key)) issue(ctx, 'error', ['environments', env, key], 'campo desconocido (no es un campo de entorno ni un componente del proyecto)', true);
    }
    const domainsMap = (isPlainObject(envBlock.domains) ? envBlock.domains : {}) as Record<string, string>;
    for (const c of Object.keys(domainsMap)) {
      if (!components.includes(c)) issue(ctx, 'error', ['environments', env, 'domains', c], `el componente "${c}" no existe en el proyecto`, true);
    }
    const aliasesMap = (isPlainObject(envBlock.aliases) ? envBlock.aliases : {}) as Record<string, string[]>;
    for (const c of Object.keys(aliasesMap)) {
      if (!components.includes(c)) issue(ctx, 'error', ['environments', env, 'aliases', c], `el componente "${c}" no existe en el proyecto`, true);
    }

    const envShared = pick(envBlock, ENV_FIELDS.filter((f) => f !== 'aliases'));
    const drafts: UnitDraft[] = [];
    for (const c of components) {
      const comp = raw.components[c]!;
      const compEnv = pick(comp as unknown as Obj, ENV_FIELDS);
      const override = isPlainObject(envBlock[c]) ? (envBlock[c] as Obj) : undefined;
      const sharedForComp = { ...envShared };
      // En proyectos, database del entorno la usa solo el componente api.
      if (comp.type !== 'api') delete sharedForComp.database;
      const settings = mergeLayers(
        hangarDefaults(env, comp.type),
        serverLayer(server),
        raw.defaults as Obj | undefined,
        compEnv,
        sharedForComp,
        aliasesMap[c] ? { aliases: aliasesMap[c] } : undefined,
        override ? pick(override, ENV_FIELDS) : undefined,
      );
      if (comp.type !== 'api' && settings.database !== undefined && override?.database === undefined && compEnv.database === undefined) {
        delete settings.database;
      }
      let ownDomain: string | undefined = domainsMap[c];
      let mountPath: string | undefined;
      if (routing === 'same-domain' && comp.type === 'api') {
        mountPath = comp.path ?? raw.api_path ?? DEFAULTS.api_path;
      } else if (!ownDomain && raw.base_domain) {
        ownDomain = generatedDomain(raw.base_domain, env, c, hasWeb);
      }
      drafts.push({
        component: c,
        type: comp.type,
        unitFields: pick(comp as unknown as Obj, UNIT_FIELDS),
        settings,
        envPath: ['environments', env],
        ...(ownDomain ? { ownDomain } : {}),
        ...(mountPath ? { mountPath } : {}),
      });
    }

    // Dominios y URLs de cada componente en este entorno, para las referencias.
    const webDraft = drafts.find((d) => d.component === 'web');
    const compInfo = new Map<string, { url?: string; domain?: string }>();
    for (const d of drafts) {
      let url: string | undefined;
      if (d.mountPath && webDraft?.ownDomain) url = `https://${webDraft.ownDomain}${d.mountPath === '/' ? '' : d.mountPath}`;
      else if (d.ownDomain) url = `https://${d.ownDomain}`;
      compInfo.set(d.component!, { ...(url ? { url } : {}), ...(d.ownDomain ? { domain: d.ownDomain } : {}) });
    }
    // Orígenes de las webs del entorno (para cors_origins: auto).
    const staticOrigins: string[] = [];
    for (const d of drafts) {
      if (d.type !== 'static') continue;
      if (d.ownDomain) staticOrigins.push(`https://${d.ownDomain}`);
      for (const a of (d.settings.aliases as string[] | undefined) ?? []) staticOrigins.push(`https://${a}`);
    }
    const mounts: ApiMount[] = drafts
      .filter((d) => d.mountPath)
      .map((d) => ({
        path: d.mountPath!,
        component: d.component!,
        vhost: vhostName({ app: raw.name, component: d.component!, env }),
        ref: formatRef({ app: raw.name, component: d.component!, env }),
      }));

    for (const d of drafts) {
      const unit = finishUnit(raw.name, d.component, env, d, compInfo, staticOrigins, ctx, true);
      if (d.mountPath && webDraft) {
        unit.mountedAt = { path: d.mountPath, webVhost: vhostName({ app: raw.name, component: 'web', env }), webComponent: 'web' };
      }
      if (routing === 'same-domain' && d.component === 'web') unit.apiMounts = mounts;
      units.push(unit);
    }
  }

  return { name: raw.name, file: input.file, isProject: true, routing, components, envNames, units };
}

function finishUnit(
  app: string,
  component: string | undefined,
  env: string,
  d: UnitDraft,
  comps: Map<string, { url?: string; domain?: string }>,
  staticOrigins: string[],
  ctx: Ctx,
  inProject: boolean,
): ResolvedEnv {
  const s = d.settings as RawEnvSettings & Obj;
  const u = d.unitFields;
  const id = { app, ...(component ? { component } : {}), env };
  const ref = formatRef(id);
  const where = component ? [...d.envPath] : d.envPath;

  const refError = (path: PathSeg[]) => (msg: string) => issue(ctx, 'error', path, msg);

  // vars: valores a texto, con referencias resueltas.
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.vars ?? {})) {
    vars[k] = resolveRefsInString(String(v), env, comps, refError([...where, 'vars', k]));
  }
  let publicConfig: Record<string, unknown> | undefined;
  if (s.public_config !== undefined) {
    publicConfig = resolveRefsDeep(s.public_config, (str, p) => resolveRefsInString(str, env, comps, refError([...where, 'public_config', ...p]))) as Record<
      string,
      unknown
    >;
  }

  const rawNginx = (s.nginx ?? {}) as Obj;
  let cors: string[] = [];
  if (rawNginx.cors_origins === 'auto') {
    cors = [...new Set(staticOrigins)];
    if (!inProject) issue(ctx, 'warning', [...where, 'nginx', 'cors_origins'], 'cors_origins: auto solo tiene efecto en proyectos; aquí queda vacío');
  } else if (Array.isArray(rawNginx.cors_origins)) cors = rawNginx.cors_origins as string[];

  const nginx: NginxSettings = {
    max_body_size: String(rawNginx.max_body_size),
    proxy_timeout: String(rawNginx.proxy_timeout),
    ...(rawNginx.rate_limit ? { rate_limit: String(rawNginx.rate_limit) } : {}),
    rate_limit_burst: Number(rawNginx.rate_limit_burst),
    cors_origins: cors,
    basic_auth: Boolean(rawNginx.basic_auth),
    allow_ips: (rawNginx.allow_ips as string[]) ?? [],
    websockets: rawNginx.websockets !== false,
    headers: (rawNginx.headers as Record<string, string>) ?? {},
    redirects: (rawNginx.redirects as Record<string, string>) ?? {},
    cache_static: Boolean(rawNginx.cache_static),
    noindex: Boolean(rawNginx.noindex),
    locations: (rawNginx.locations as NginxSettings['locations']) ?? {},
    ...(rawNginx.extra ? { extra: String(rawNginx.extra) } : {}),
    ...(rawNginx.template ? { template: String(rawNginx.template) } : {}),
  };

  const mig = (s.migrations ?? {}) as Obj;
  const migrations: ResolvedEnv['migrations'] = {
    tool: (mig.tool as ResolvedEnv['migrations']['tool']) ?? 'none',
    ...(mig.command ? { command: String(mig.command) } : {}),
    ...(mig.status_command ? { status_command: String(mig.status_command) } : {}),
    auto: mig.auto !== false,
    timeout: String(mig.timeout ?? DEFAULTS.migrations_timeout),
    dir: String(mig.dir ?? DEFAULTS.migrations_dir),
  };

  const type = d.type;
  const domain = d.ownDomain;
  let url: string | undefined;
  if (component) url = comps.get(component)?.url;
  else if (domain) url = `https://${domain}`;

  const unit: ResolvedEnv = {
    ref,
    app,
    ...(component ? { project: app, component } : {}),
    unit: unitName(id),
    env,
    vhost: vhostName(id),
    file: ctx.file,
    type,
    ...(u.repo ? { repo: String(u.repo) } : {}),
    node: String(u.node ?? DEFAULTS.node),
    ci: { ...((u.ci as RawCi | undefined) ?? {}) },
    healthcheck: String(u.healthcheck ?? DEFAULTS.healthcheck),
    spa: u.spa !== false,
    public_config_path: String(u.public_config_path ?? DEFAULTS.public_config_path),
    ...(domain ? { domain } : {}),
    aliases: (s.aliases as string[]) ?? [],
    redirect_aliases: s.redirect_aliases !== false,
    ...(url ? { url } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    deploy: s.deploy ?? 'auto',
    protected: Boolean(s.protected),
    enabled: s.enabled !== false,
    port: (s.port as number | 'auto') ?? 'auto',
    instances: Number(s.instances),
    memory_limit: String(s.memory_limit),
    ...(s.database ? { database: s.database } : {}),
    vars,
    ...(publicConfig ? { public_config: publicConfig } : {}),
    nginx,
    backups: {
      daily: Boolean(s.backups?.daily),
      keep_daily: Number(s.backups?.keep_daily),
      keep_weekly: Number(s.backups?.keep_weekly),
    },
    ...(s.reset ? { reset: s.reset } : {}),
    keep_releases: Number(s.keep_releases),
    migrations,
    data: (u.data as ResolvedEnv['data']) ?? {},
    apiMounts: [],
  };

  // Validaciones por unidad
  if (!domain && !d.mountPath) {
    issue(
      ctx,
      'error',
      where,
      inProject ? `falta el dominio del componente "${component}": define base_domain o domains.${component}` : 'falta el campo obligatorio "domain"',
    );
  }
  if (migrations.tool === 'command' && !migrations.command) {
    issue(ctx, 'error', component ? ['components', component, 'migrations'] : ['migrations'], 'migrations.tool: command necesita "command"');
  }
  if (type === 'static') {
    if (migrations.tool !== 'none') issue(ctx, 'warning', where, 'las migraciones solo se aplican a APIs; se ignoran en una web');
    if (!inProject && unit.database) issue(ctx, 'warning', [...where, 'database'], 'una web no usa base de datos; se ignora');
  }
  if (type === 'api' && migrations.tool !== 'none' && !unit.database) {
    issue(ctx, 'error', where, 'hay migraciones configuradas pero el entorno no tiene "database"');
  }
  if (unit.reset && !unit.database) issue(ctx, 'error', [...where, 'reset'], 'reset necesita que el entorno tenga "database"');
  if (unit.reset && !unit.data.seed) issue(ctx, 'warning', [...where, 'reset'], 'reset sin data.seed deja la base vacía después de migrar');
  if (unit.deploy === 'auto' && !unit.branch) {
    issue(ctx, 'warning', where, 'el entorno no tiene "branch": solo se despliega a mano (Run workflow) o con promote');
  }
  if (!unit.repo) issue(ctx, 'warning', component ? ['components', component] : [], 'sin "repo": ci-gate rechazará los deploys de esta unidad');
  if (nginx.extra && nginx.template) issue(ctx, 'warning', [...where, 'nginx'], 'nginx.extra y nginx.template juntos: el snippet se incluye solo si la plantilla lo hace');
  return unit;
}
