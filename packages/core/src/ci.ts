/**
 * Preparación de GitHub (plan 1.6, especificación 6): `hangar ci setup` muestra los secrets,
 * environments y el workflow de una unidad; `hangar ci rotate-keys` cambia las llaves de deploy.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { audited } from './audit';
import { getApp, type ConfigModel } from './config/load';
import type { ResolvedEnv } from './config/types';
import type { Scope } from './deploy/gate';
import { ForbiddenError, InvalidInputError } from './errors';
import { ensureDir, readText, writeFile } from './fsx';
import { APPS_USER, DEPLOY_USER, type Ref } from './naming';
import { mutateOk, record, type Sys } from './sys';

export const HANGAR_REPO_PLACEHOLDER = 'mi-org/hangar';
export const WORKFLOW_TAG = 'v1';

/**
 * Prefijo de los secrets: el nombre del servidor en mayúsculas, con `-` cambiado por `_`
 * (GitHub no acepta guiones en nombres de secrets). Es también el valor del input `server`.
 */
export function secretPrefix(serverName: string): string {
  return serverName.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

/** Repo `owner/name` de hangar según `updates.source` (`github:owner/name`). */
export function hangarRepo(model: ConfigModel): string {
  const src = model.server.updates?.source ?? '';
  const m = /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(src);
  return m ? m[1]! : HANGAR_REPO_PLACEHOLDER;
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
}

function unique<T>(list: T[]): T[] {
  return [...new Set(list)];
}

function workflowYaml(opts: { hangar: string; prefix: string; app: string; unit: ResolvedEnv; branches: string[]; shared: boolean; name: string }): string {
  const u = opts.unit;
  const kind = u.type === 'api' ? 'deploy-api.yml' : 'deploy-static.yml';
  const lines = [
    `name: ${opts.name}`,
    'on:',
    '  push:',
    `    branches: [${opts.branches.join(', ')}]`,
    ...(opts.shared && u.component ? [`    paths: ['${u.component}/**']`] : []),
    '  workflow_dispatch:',
    '    inputs:',
    '      environment:',
    '        description: Entorno destino (vacío = el de la rama)',
    '        type: string',
    'jobs:',
    '  deploy:',
    `    uses: ${opts.hangar}/.github/workflows/${kind}@${WORKFLOW_TAG}`,
    '    with:',
    `      server: ${opts.prefix.toLowerCase()}`,
    `      app: ${opts.app}`,
    ...(u.component ? [`      component: ${u.component}`] : []),
    ...(opts.shared && u.component ? [`      working_directory: ${u.component}`] : []),
    '      environment: ${{ inputs.environment }}',
    ...(u.type === 'static' ? ['      build: true                # false si el repo trae la carpeta ya compilada', '      build_command: npm run build', '      output: www                # Angular moderno: dist/<proyecto>/browser'] : []),
    `      node: ${u.node}`,
    '    secrets: inherit',
  ];
  return lines.join('\n') + '\n';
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
  const hangar = hangarRepo(model);
  if (hangar === HANGAR_REPO_PLACEHOLDER) warnings.push(`updates.source no apunta a GitHub: cambia ${HANGAR_REPO_PLACEHOLDER} por el repo de hangar en el workflow`);

  const repos = unique(all.map((u) => u.repo).filter((r): r is string => Boolean(r)));
  if (repos.length === 0) warnings.push(`${app.name} no tiene repo en el registro: ci-gate rechazará los deploys hasta que lo agregues`);
  if (repos.length > 1) warnings.push(`los componentes usan repos distintos (${repos.join(', ')}): corre ci setup por componente`);
  const repo = repos[0];

  const components = unique(all.map((u) => u.component));
  const shared = app.isProject && components.length > 1 && unique(app.units.map((u) => u.repo)).length === 1;
  const units: CiUnitSetup[] = components.map((component) => {
    const envs = all.filter((u) => u.component === component);
    const first = envs[0]!;
    const branches = unique(envs.filter((u) => u.deploy !== 'manual' && u.branch).map((u) => u.branch!));
    const name = component ? `Deploy ${component}` : 'Deploy';
    return {
      ref: component ? `${app.name}/${component}` : app.name,
      ...(component ? { component } : {}),
      workflow: first.type === 'api' ? 'deploy-api.yml' : 'deploy-static.yml',
      file: `.github/workflows/${component ? `deploy-${component}` : 'deploy'}.yml`,
      branches,
      manualEnvs: envs.filter((u) => u.deploy === 'manual').map((u) => u.env),
      protectedEnvs: envs.filter((u) => u.protected).map((u) => u.env),
      yaml: workflowYaml({ hangar, prefix, app: app.name, unit: first, branches: branches.length > 0 ? branches : ['main'], shared, name }),
    };
  });

  const host = serverHost(sys, model);
  const hostKey = (await readText(sys.paths.sshHostKey))?.trim().split(/\s+/).slice(0, 2).join(' ');
  const port = String(model.server.server.ssh_port ?? 22);
  const secrets: CiSecret[] = [
    { name: `${prefix}_HOST`, scope: 'repo', ...(host ? { value: host } : {}), note: 'IP o dominio del servidor' },
    { name: `${prefix}_PORT`, scope: 'repo', value: port, note: 'puerto SSH' },
    { name: `${prefix}_KNOWN_HOSTS`, scope: 'repo', ...(hostKey && host ? { value: `${port === '22' ? host : `[${host}]:${port}`} ${hostKey}` } : {}), note: 'huella del servidor (evita que otro se haga pasar por él)' },
    { name: `${prefix}_DEPLOY_KEY`, scope: 'repo', note: 'llave privada standard (la mostró el instalador o hangar ci rotate-keys)' },
    { name: `${prefix}_DEPLOY_KEY_PROTECTED`, scope: 'production', note: 'llave privada protected; solo en el environment production de este repo' },
  ];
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
  };
}

// ---------------------------------------------------------------------------
// Llaves de deploy
// ---------------------------------------------------------------------------

export const SCOPES: Scope[] = ['standard', 'protected'];

export function authorizedKeyLine(scope: Scope, publicKey: string): string {
  return `command="sudo -u ${APPS_USER} /opt/hangar/current/bin/ci-gate --scope=${scope}",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ${publicKey.trim()}`;
}

export interface RotatedKey {
  scope: Scope;
  publicKey?: string;
  /** Se muestra una sola vez y no queda en el servidor. */
  privateKey?: string;
  secret: string;
}

/**
 * `hangar ci rotate-keys [--scope]`: genera un par nuevo por alcance, reemplaza su línea en
 * authorized_keys y devuelve la privada para copiarla a GitHub. La llave anterior deja de servir
 * de inmediato (los deploys en curso terminan; los siguientes necesitan el secret nuevo).
 */
export async function rotateKeys(sys: Sys, model: ConfigModel, scopes: Scope[] = SCOPES, opts: { yes?: boolean } = {}): Promise<RotatedKey[]> {
  for (const s of scopes) if (!SCOPES.includes(s)) throw new InvalidInputError(`alcance inválido: ${s}`);
  if (!opts.yes && !sys.dryRun) throw new ForbiddenError('rotar las llaves corta los deploys hasta actualizar los secrets de GitHub: confirma con --yes');
  const prefix = secretPrefix(model.server.server.name);
  const secretOf = (s: Scope) => (s === 'standard' ? `${prefix}_DEPLOY_KEY` : `${prefix}_DEPLOY_KEY_PROTECTED`);
  return audited(sys, 'ci rotate-keys', { scopes }, async () => {
    const file = sys.paths.deployAuthorizedKeys;
    if (sys.dryRun) {
      for (const s of scopes) record(sys, { action: 'write', target: file, detail: `llave nueva ${s}` });
      return scopes.map((scope) => ({ scope, secret: secretOf(scope) }));
    }
    await ensureDir(sys, sys.paths.tmpDir, { mode: 0o700 });
    const tmp = await mkdtemp(path.join(sys.paths.tmpDir, 'keys-'));
    try {
      const out: RotatedKey[] = [];
      let lines = ((await readText(file)) ?? '').split('\n').filter((l) => l.trim() !== '');
      for (const scope of scopes) {
        const key = path.join(tmp, scope);
        await mutateOk(sys, 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `hangar-${scope}`, '-f', key]);
        const publicKey = (await readFile(`${key}.pub`, 'utf8')).trim();
        const privateKey = await readFile(key, 'utf8');
        lines = [...lines.filter((l) => !l.includes(`--scope=${scope}"`)), authorizedKeyLine(scope, publicKey)];
        out.push({ scope, publicKey, privateKey, secret: secretOf(scope) });
      }
      await ensureDir(sys, path.dirname(file), { mode: 0o700, owner: DEPLOY_USER, group: DEPLOY_USER });
      await writeFile(sys, file, lines.join('\n') + '\n', { mode: 0o600, owner: DEPLOY_USER, group: DEPLOY_USER });
      return out;
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
}
