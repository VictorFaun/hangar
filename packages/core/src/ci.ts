/**
 * Preparación de GitHub (plan 1.6, especificación 6): `hangar ci setup` muestra los secrets,
 * environments y el workflow de una unidad; `hangar ci rotate-keys` cambia las llaves de deploy.
 */
import { audited } from './audit';
import { getApp, type ConfigModel } from './config/load';
import type { ResolvedEnv } from './config/types';
import type { Scope } from './deploy/gate';
import { listDeployKeys, replaceKeys, SCOPES } from './deploykeys';
import { ForbiddenError, InvalidInputError } from './errors';
import { readText } from './fsx';
import type { Ref } from './naming';
import type { Sys } from './sys';
import { render } from './templates';
import { VERSION } from './version';
import { readWorkflowRecords, type WorkflowRecord } from './workflows';

/**
 * Revisión del formato de los workflows que genera `hangar ci setup` (D-107). Sube solo cuando
 * cambian las plantillas de templates/ci; un deploy con una revisión menor hace que doctor y el
 * panel avisen que el workflow de esa app es antiguo. 1 = los workflows cortos con `@v1`.
 */
export const WORKFLOW_REVISION = 2;

/**
 * Prefijo de los secrets: el nombre del servidor en mayúsculas, con `-` cambiado por `_`
 * (GitHub no acepta guiones en nombres de secrets). Es también el valor del input `server`.
 */
export function secretPrefix(serverName: string): string {
  return serverName.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

export interface CiSecret {
  name: string;
  /** `repo` (de repo u organización) o `production` (secreto del environment, en cada repo). */
  scope: 'repo' | 'production';
  /** Valor conocido por el servidor (host, puerto, known_hosts). Las llaves privadas no se guardan. */
  value?: string;
  note: string;
}

export interface CiUnitSetup {
  ref: string;
  component?: string;
  workflow: 'deploy-api.yml' | 'deploy-static.yml';
  file: string;
  branches: string[];
  manualEnvs: string[];
  protectedEnvs: string[];
  /** Para el asistente de Conectar repo (D-116): tipo, Node, sección ci: y su valor efectivo, y la rama de cada entorno. */
  type: ResolvedEnv['type'];
  node: string;
  ci: ResolvedEnv['ci'];
  build: CiBuild;
  envs: { env: string; branch?: string; deploy: 'auto' | 'manual'; protected: boolean }[];
  yaml: string;
}

export interface CiSetup {
  app: string;
  repo?: string;
  server: string;
  prefix: string;
  secrets: CiSecret[];
  environments: { name: string; note: string }[];
  command: string;
  units: CiUnitSetup[];
  warnings: string[];
  /** Llaves de deploy instaladas: las propias de la app (D-110) y las del servidor. */
  keys: { app: Scope[]; server: Scope[] };
  /** El último deploy que llegó desde GitHub para esta app (lo anota ci-gate). */
  last_deploy?: WorkflowRecord & { ref: string };
}

function unique<T>(list: T[]): T[] {
  return [...new Set(list)];
}

/** Cómo compila GitHub Actions una unidad: la sección ci: del registro con sus valores por defecto (D-116). */
export interface CiBuild {
  /** Solo webs: false si el repo trae la carpeta ya compilada. */
  build: boolean;
  build_command: string;
  /** Solo webs: carpeta compilada, relativa a working_directory. */
  output: string;
  /** Carpeta del repo donde está el package.json. */
  working_directory: string;
  /** Solo APIs. */
  test_command: string;
}

export const CI_DEFAULTS = { build: true, build_command: 'npm run build', output: 'www', test_command: 'npm test --if-present' } as const;

export function ciBuild(u: ResolvedEnv, shared = false): CiBuild {
  const c = u.ci ?? {};
  return {
    build: c.build ?? CI_DEFAULTS.build,
    build_command: c.build_command ?? CI_DEFAULTS.build_command,
    output: c.output ?? CI_DEFAULTS.output,
    working_directory: c.working_directory ?? (shared && u.component ? u.component : '.'),
    test_command: c.test_command ?? CI_DEFAULTS.test_command,
  };
}

/**
 * Workflow completo para el repo de la app (D-107): sale de templates/ci/<tipo> (o de una copia en
 * /etc/hangar/templates/ci/) con los valores de esta unidad. No usa nada del repo de hangar.
 */
async function workflowYaml(sys: Sys, opts: { prefix: string; app: string; unit: ResolvedEnv; ref: string; branches: string[]; shared: boolean; name: string }): Promise<string> {
  const u = opts.unit;
  const kind = u.type === 'api' ? 'deploy-api.yml' : 'deploy-static.yml';
  const b = ciBuild(u, opts.shared);
  // Los valores van entre comillas dobles de JSON, que YAML lee igual (D-116).
  const q = (v: string) => JSON.stringify(v);
  return render(sys, `ci/${kind}`, {
    version: VERSION,
    revision: WORKFLOW_REVISION,
    ref: opts.ref,
    name: opts.name,
    server: opts.prefix.toLowerCase(),
    prefix: opts.prefix,
    app: opts.app,
    component: u.component ?? '',
    branches: opts.branches.map((b) => JSON.stringify(b)),
    paths: opts.shared && u.component ? u.component : '',
    workingDirectory: q(b.working_directory),
    node: u.node,
    build: q(String(b.build)),
    buildCommand: q(b.build_command),
    output: q(b.output),
    testCommand: q(b.test_command),
  });
}

/** Dirección pública para el secret `<SERVIDOR>_HOST`. */
function serverHost(sys: Sys, model: ConfigModel): string | undefined {
  const ip = model.server.server.public_ip;
  if (Array.isArray(ip) && ip.length > 0) return ip[0];
  if (typeof ip === 'string' && ip) return ip;
  return sys.net.localAddresses().find((a) => !/^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|fe80:|fd)/.test(a));
}

/** `hangar ci setup <app|proyecto[/componente]>`: qué crear en GitHub. No cambia nada. */
export async function ciSetup(sys: Sys, model: ConfigModel, ref: Ref): Promise<CiSetup> {
  const app = getApp(model, ref.app);
  if (ref.env) throw new InvalidInputError('ci setup recibe la app o el componente, sin entorno');
  if (ref.component !== undefined && !app.components.includes(ref.component)) throw new InvalidInputError(`el proyecto "${ref.app}" no tiene el componente "${ref.component}"`);
  const all = app.units.filter((u) => ref.component === undefined || u.component === ref.component);
  const warnings: string[] = [];
  const serverName = model.server.server.name;
  const prefix = secretPrefix(serverName);

  const repos = unique(all.map((u) => u.repo).filter((r): r is string => Boolean(r)));
  if (repos.length === 0) warnings.push(`${app.name} no tiene repo en el registro: ci-gate rechazará los deploys hasta que lo agregues`);
  if (repos.length > 1) warnings.push(`los componentes usan repos distintos (${repos.join(', ')}): corre ci setup por componente`);
  const repo = repos[0];

  const components = unique(all.map((u) => u.component));
  const shared = app.isProject && components.length > 1 && unique(app.units.map((u) => u.repo)).length === 1;
  const units: CiUnitSetup[] = [];
  for (const component of components) {
    const envs = all.filter((u) => u.component === component);
    const first = envs[0]!;
    const branches = unique(envs.filter((u) => u.deploy !== 'manual' && u.branch).map((u) => u.branch!));
    const name = component ? `Deploy ${component}` : 'Deploy';
    const ref = component ? `${app.name}/${component}` : app.name;
    units.push({
      ref,
      ...(component ? { component } : {}),
      workflow: first.type === 'api' ? 'deploy-api.yml' : 'deploy-static.yml',
      file: `.github/workflows/${component ? `deploy-${component}` : 'deploy'}.yml`,
      branches,
      manualEnvs: envs.filter((u) => u.deploy === 'manual').map((u) => u.env),
      protectedEnvs: envs.filter((u) => u.protected).map((u) => u.env),
      type: first.type,
      node: first.node,
      ci: first.ci,
      build: ciBuild(first, shared),
      envs: envs.map((u) => ({ env: u.env, ...(u.branch ? { branch: u.branch } : {}), deploy: u.deploy, protected: u.protected })),
      yaml: await workflowYaml(sys, { prefix, app: app.name, unit: first, ref, branches: branches.length > 0 ? branches : ['main'], shared, name }),
    });
  }

  const host = serverHost(sys, model);
  const hostKey = (await readText(sys.paths.sshHostKey))?.trim().split(/\s+/).slice(0, 2).join(' ');
  const port = String(model.server.server.ssh_port ?? 22);
  const secrets: CiSecret[] = [
    { name: `${prefix}_HOST`, scope: 'repo', ...(host ? { value: host } : {}), note: 'IP o dominio del servidor' },
    { name: `${prefix}_PORT`, scope: 'repo', value: port, note: 'puerto SSH' },
    { name: `${prefix}_KNOWN_HOSTS`, scope: 'repo', ...(hostKey && host ? { value: `${port === '22' ? host : `[${host}]:${port}`} ${hostKey}` } : {}), note: 'huella del servidor (evita que otro se haga pasar por él)' },
    { name: `${prefix}_DEPLOY_KEY`, scope: 'repo', note: `llave privada standard de esta app: la genera hangar ci keys ${app.name}` },
    { name: `${prefix}_DEPLOY_KEY_PROTECTED`, scope: 'production', note: `llave privada protected de esta app (hangar ci keys ${app.name}); solo en el environment production de este repo` },
  ];
  const installed = await listDeployKeys(sys);
  const keys = {
    app: SCOPES.filter((s) => installed.some((k) => k.scope === s && k.app === app.name)),
    server: SCOPES.filter((s) => installed.some((k) => k.scope === s && k.app === undefined)),
  };
  const records = Object.entries(await readWorkflowRecords(sys))
    .filter(([ref, r]) => ref.split(/[@/]/)[0] === app.name && typeof r.at === 'string')
    .sort(([, x], [, y]) => y.at.localeCompare(x.at));
  const last = records[0];
  if (!host) warnings.push('no se pudo saber la IP pública: agrega server.public_ip en server.yml o escribe el host a mano');
  return {
    app: app.name,
    ...(repo ? { repo } : {}),
    server: serverName,
    prefix,
    secrets,
    environments: [
      { name: 'production', note: 'con revisores obligatorios (tú); guarda la llave protegida' },
      { name: 'auto', note: 'sin reglas' },
    ],
    command: `scripts/setup-github-repo.sh ${repo ?? '<owner/repo>'} ${prefix.toLowerCase()}`,
    units,
    warnings,
    keys,
    ...(last ? { last_deploy: { ref: last[0], ...last[1] } } : {}),
  };
}

// ---------------------------------------------------------------------------
// Llaves de deploy
// ---------------------------------------------------------------------------

export interface RotatedKey {
  scope: Scope;
  publicKey?: string;
  /** Se muestra una sola vez y no queda en el servidor. */
  privateKey?: string;
  secret: string;
}

function secretOf(prefix: string, s: Scope): string {
  return s === 'standard' ? `${prefix}_DEPLOY_KEY` : `${prefix}_DEPLOY_KEY_PROTECTED`;
}

/**
 * `hangar ci rotate-keys [--scope]`: genera un par nuevo por alcance para las llaves del servidor,
 * reemplaza su línea en authorized_keys y devuelve la privada para copiarla a GitHub. La llave
 * anterior deja de servir de inmediato (los deploys en curso terminan; los siguientes necesitan el
 * secret nuevo). Las llaves propias de cada app no se tocan.
 */
export async function rotateKeys(sys: Sys, model: ConfigModel, scopes: Scope[] = SCOPES, opts: { yes?: boolean } = {}): Promise<RotatedKey[]> {
  for (const s of scopes) if (!SCOPES.includes(s)) throw new InvalidInputError(`alcance inválido: ${s}`);
  if (!opts.yes && !sys.dryRun) throw new ForbiddenError('rotar las llaves corta los deploys hasta actualizar los secrets de GitHub: confirma con --yes');
  const prefix = secretPrefix(model.server.server.name);
  return audited(sys, 'ci rotate-keys', { scopes }, async () => (await replaceKeys(sys, { scopes })).map((k) => ({ ...k, secret: secretOf(prefix, k.scope) })));
}

export interface AppKeys {
  app: string;
  /** Había llaves de esta app y se reemplazaron (las anteriores dejaron de servir). */
  replaced: boolean;
  keys: RotatedKey[];
}

/**
 * `hangar ci keys <app>` (D-110): llaves de deploy propias de una app, standard y protected.
 * ci-gate las acepta solo para esa app. Si ya había, reemplazarlas corta los deploys de ese repo
 * hasta actualizar sus secrets, por eso pide --yes; los demás repos no se enteran.
 */
export async function appKeys(sys: Sys, model: ConfigModel, name: string, opts: { yes?: boolean } = {}): Promise<AppKeys> {
  const app = getApp(model, name);
  const replaced = (await listDeployKeys(sys)).some((k) => k.app === app.name);
  if (replaced && !opts.yes && !sys.dryRun) throw new ForbiddenError(`${app.name} ya tiene llaves: las nuevas reemplazan a las actuales y sus deploys fallan hasta que actualices los secrets de su repo. Confirma con --yes`);
  const prefix = secretPrefix(model.server.server.name);
  return audited(sys, 'ci keys', { app: app.name }, async () => ({
    app: app.name,
    replaced,
    keys: (await replaceKeys(sys, { scopes: SCOPES, app: app.name })).map((k) => ({ ...k, secret: secretOf(prefix, k.scope) })),
  }));
}
