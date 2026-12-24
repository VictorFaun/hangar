/**
 * Nombres, referencias y rutas (especificación, secciones 1 y 2).
 * Ningún otro módulo arma rutas ni nombres a mano: todo sale de aquí.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { InvalidInputError } from './errors';

// ---------------------------------------------------------------------------
// Expresiones de validación
// ---------------------------------------------------------------------------

export const RE = {
  name: /^[a-z][a-z0-9-]{0,30}$/,
  component: /^[a-z][a-z0-9]{0,15}$/,
  database: /^[a-z][a-z0-9_]{0,63}$/,
  release: /^\d{8}-\d{6}-[0-9a-f]{7}$/,
  commit: /^[0-9a-f]{7,40}$/,
  // Sin guion al inicio (D-083): git no admite esas ramas y no deben parecer una opción.
  branch: /^(?!-)[A-Za-z0-9._/-]{1,100}$/,
  repo: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
  envKey: /^[A-Za-z_][A-Za-z0-9_]*$/,
  linuxUser: /^[a-z_][a-z0-9_-]{0,31}$/,
  hostname: /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/,
  module: /^[a-z][a-z0-9-]{0,30}$/,
  version: /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
} as const;

export function isValidName(s: string): boolean {
  return RE.name.test(s);
}

export function assertName(s: string, what = 'nombre'): string {
  if (!RE.name.test(s)) throw new InvalidInputError(`${what} inválido: "${s}" (minúsculas, números y guiones; máximo 31)`);
  return s;
}

export function assertComponent(s: string): string {
  if (!RE.component.test(s)) throw new InvalidInputError(`componente inválido: "${s}" (minúsculas y números; máximo 16)`);
  return s;
}

export function assertRelease(s: string): string {
  if (!RE.release.test(s)) throw new InvalidInputError(`release inválida: "${s}" (formato YYYYMMDD-HHMMSS-<sha7>)`);
  return s;
}

// ---------------------------------------------------------------------------
// Unidades y referencias
// ---------------------------------------------------------------------------

/** Una unidad desplegable: una app sola o un componente de un proyecto. */
export interface UnitId {
  /** Nombre de la app o del proyecto (nombre del archivo de registro). */
  app: string;
  /** Componente, solo en proyectos. */
  component?: string;
}

export interface EnvId extends UnitId {
  env: string;
}

/** Referencia escrita en un comando: `<app>[@env]`, `<proyecto>[/<comp>][@env]`. */
export interface Ref {
  app: string;
  component?: string;
  env?: string;
}

/** Parsea `<app>@<env>`, `<proyecto>/<componente>@<env>` y sus formas sin entorno. */
export function parseRef(input: string): Ref {
  const m = /^([^/@]+)(?:\/([^/@]+))?(?:@([^/@]+))?$/.exec(input);
  if (!m) throw new InvalidInputError(`referencia inválida: "${input}" (usa <app>@<entorno> o <proyecto>/<componente>@<entorno>)`);
  const [, app, component, env] = m;
  assertName(app!, 'nombre de app o proyecto');
  if (component !== undefined) assertComponent(component);
  if (env !== undefined) assertName(env, 'nombre de entorno');
  return { app: app!, ...(component !== undefined ? { component } : {}), ...(env !== undefined ? { env } : {}) };
}

/** Exige `@entorno` explícito (comandos que cambian o borran datos). */
export function parseEnvRef(input: string): Ref & { env: string } {
  const ref = parseRef(input);
  if (!ref.env) throw new InvalidInputError(`falta el entorno en "${input}": este comando exige <app>@<entorno>`);
  return ref as Ref & { env: string };
}

export function formatRef(ref: Ref): string {
  return `${ref.app}${ref.component ? `/${ref.component}` : ''}${ref.env ? `@${ref.env}` : ''}`;
}

/** Unidad: `<app>` o `<proyecto>-<componente>`. */
export function unitName(id: UnitId): string {
  return id.component ? `${id.app}-${id.component}` : id.app;
}

/** Vhost, proceso PM2, prefijo de logs y `--cert-name`: `<unidad>-<entorno>`. */
export function vhostName(id: EnvId): string {
  return `${unitName(id)}-${id.env}`;
}

export const processName = vhostName;

/** `--cert-name` de una unidad: `hangar-<vhost>`, para que en /etc/letsencrypt se distinga de los ajenos (D-101). */
export function unitCertName(vhost: string): string {
  return `hangar-${vhost}`;
}

export function certName(id: EnvId): string {
  return unitCertName(vhostName(id));
}

// Usuarios del sistema de hangar (D-101): con prefijo para no chocar con cuentas que ya existan.
export const APPS_USER = 'hangar-apps';
export const DEPLOY_USER = 'hangar-deploy';
export const PANEL_SYSTEM_USER = 'hangar-panel';

/** `--cert-name` del panel en modo ip. Lleva `_`, que ningún vhost de app puede tener. */
export const PANEL_CERT_NAME = 'hangar_panel';

/** Zona `limit_req`: `hangar_<unidad>_<entorno>` con `-` cambiado por `_`. */
export function limitReqZone(id: EnvId): string {
  return `hangar_${vhostName(id).replaceAll('-', '_')}`;
}

// ---------------------------------------------------------------------------
// Releases, bases y backups
// ---------------------------------------------------------------------------

function pad(n: number, len = 2): string {
  return String(n).padStart(len, '0');
}

/** `YYYYMMDD-HHMMSS-<sha7>` en UTC. */
export function releaseName(commit: string, date: Date = new Date()): string {
  if (!RE.commit.test(commit)) throw new InvalidInputError(`commit inválido: "${commit}"`);
  const d = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
  const t = `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `${d}-${t}-${commit.slice(0, 7)}`;
}

export function parseReleaseName(release: string): { date: Date; sha: string } {
  assertRelease(release);
  const [d, t, sha] = release.split('-') as [string, string, string];
  const date = new Date(
    Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)), Number(t.slice(0, 2)), Number(t.slice(2, 4)), Number(t.slice(4, 6))),
  );
  return { date, sha };
}

const MYSQL_USER_MAX = 32;

function dbUserBase(database: string): string {
  if (!RE.database.test(database)) throw new InvalidInputError(`nombre de base inválido: "${database}"`);
  if (`${database}_app`.length <= MYSQL_USER_MAX) return database;
  const hash = createHash('sha256').update(database).digest('hex').slice(0, 4);
  return `${database.slice(0, 23)}_${hash}`;
}

/** Usuario MySQL de la app: `<base>_app` (recortado a 32 caracteres con hash). */
export function dbAppUser(database: string): string {
  return `${dbUserBase(database)}_app`;
}

/** Usuario MySQL de migraciones: `<base>_mig`. */
export function dbMigUser(database: string): string {
  return `${dbUserBase(database)}_mig`;
}

export function snapshotName(release: string): string {
  return `pre-${assertRelease(release)}.sql.gz`;
}

/** Backup diario `YYYYMMDD.sql.gz` con la fecha dada (en la zona del servidor, la arma quien llama). */
export function dailyBackupName(date: { year: number; month: number; day: number }): string {
  return `${date.year}${pad(date.month)}${pad(date.day)}.sql.gz`;
}

// ---------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------

export interface Paths {
  root: string;
  join: (...parts: string[]) => string;

  // /opt/hangar
  opt: string;
  optCurrent: string;
  optVersion: (version: string) => string;
  runtime: string;
  usrLocalBin: string;

  // /etc/hangar
  etc: string;
  serverYml: string;
  appsDir: string;
  appFile: (app: string) => string;
  userNginxDir: string;
  userNginxFile: (file: string) => string;
  userTemplatesDir: string;
  activeSnippetsDir: string;
  secrets: string;
  secretFile: (name: string) => string;
  htpasswdFile: (vhost: string) => string;

  // /var/lib/hangar
  varLib: string;
  stateFile: string;
  /** Base del panel: usuarios, sesiones y eventos de acceso (Etapa 2). */
  panelDb: string;
  auditLog: string;
  locksDir: string;
  legacyDir: string;
  tmpDir: string;
  doctorStateFile: string;
  /** Revisión del workflow con que llegó el último deploy de cada unidad (D-107). */
  workflowsFile: string;
  backupStatusFile: string;
  toolStateFile: string;
  infraKnownHosts: string;

  // /srv/hangar/apps
  srv: string;
  appDir: (app: string) => string;
  envDir: (id: EnvId) => string;
  releasesDir: (id: EnvId) => string;
  releaseDir: (id: EnvId, release: string) => string;
  currentLink: (id: EnvId) => string;
  sharedDir: (id: EnvId) => string;
  envFile: (id: EnvId) => string;
  envMigrateFile: (id: EnvId) => string;
  ecosystemFile: (id: EnvId) => string;
  logsDir: (id: EnvId) => string;

  // /var/backups/hangar
  backups: string;
  backupEnvDir: (id: EnvId) => string;
  backupDailyDir: (id: EnvId) => string;
  backupWeeklyDir: (id: EnvId) => string;
  snapshotsDir: (id: EnvId) => string;
  envBackupsDir: (id: EnvId) => string;
  systemBackupsDir: string;

  // Nginx, certificados y web
  acmeRoot: string;
  maintenanceDir: string;
  maintenancePage: string;
  nginxSitesAvailable: string;
  nginxSitesEnabled: string;
  vhostFile: (vhost: string) => string;
  vhostLink: (vhost: string) => string;
  nginxConfD: string;
  nginxGlobalConf: string;
  nginxLogDir: string;
  /** Logs de Nginx de un vhost: hangar-<vhost>.access.log y .error.log (D-101). */
  nginxAccessLog: (vhost: string) => string;
  nginxErrorLog: (vhost: string) => string;
  letsencryptDir: string;
  letsencryptLive: (cert: string) => string;
  selfSignedDir: (cert: string) => string;

  // Archivos del sistema
  sudoersFile: string;
  /** Permisos del panel; solo existe con el módulo panel activo. */
  panelSudoersFile: string;
  cronFile: string;
  fail2banJail: string;
  /** Configuración de SSH que escribe hangar (D-099, D-112) y la de versiones anteriores. */
  sshDropin: string;
  sshDropinOld: string;
  sshSocketDropin: string;
  autoUpgrades: string;
  ufwDefaults: string;
  passwdFile: string;
  shadowFile: string;
  logrotateFile: string;

  // Usuarios
  appsHome: string;
  deployHome: string;
  deployAuthorizedKeys: string;
  sshHostKey: string;
}

/**
 * Rutas del servidor. `root` permite que las pruebas trabajen en una carpeta temporal;
 * en producción vale `/` y las rutas son POSIX.
 */
export function createPaths(root = '/'): Paths {
  const join = root === '/' ? (...p: string[]) => path.posix.join('/', ...p) : (...p: string[]) => path.join(root, ...p);

  const etc = join('etc/hangar');
  const varLib = join('var/lib/hangar');
  const srv = join('srv/hangar/apps');
  const backups = join('var/backups/hangar');
  const opt = join('opt/hangar');

  const envDir = (id: EnvId) => (id.component ? join('srv/hangar/apps', id.app, id.env, id.component) : join('srv/hangar/apps', id.app, id.env));
  const sharedDir = (id: EnvId) => `${envDir(id)}${sep(root)}shared`;
  const backupEnvDir = (id: EnvId) => join('var/backups/hangar', unitName(id), id.env);

  return {
    root,
    join,
    opt,
    optCurrent: join('opt/hangar/current'),
    optVersion: (version: string) => join('opt/hangar', version),
    runtime: join('opt/hangar/runtime'),
    usrLocalBin: join('usr/local/bin'),

    etc,
    serverYml: join('etc/hangar/server.yml'),
    appsDir: join('etc/hangar/apps'),
    appFile: (app: string) => join('etc/hangar/apps', `${assertName(app)}.yml`),
    userNginxDir: join('etc/hangar/nginx'),
    userNginxFile: (file: string) => join('etc/hangar/nginx', file),
    userTemplatesDir: join('etc/hangar/templates'),
    activeSnippetsDir: join('etc/hangar/snippets'),
    secrets: join('etc/hangar/secrets'),
    secretFile: (name: string) => join('etc/hangar/secrets', name),
    htpasswdFile: (vhost: string) => join('etc/hangar/secrets/htpasswd', vhost),

    varLib,
    stateFile: join('var/lib/hangar/state.json'),
    panelDb: join('var/lib/hangar/panel/panel.db'),
    auditLog: join('var/lib/hangar/audit.log'),
    locksDir: join('var/lib/hangar/locks'),
    legacyDir: join('var/lib/hangar/legacy'),
    tmpDir: join('var/lib/hangar/tmp'),
    doctorStateFile: join('var/lib/hangar/doctor.json'),
    workflowsFile: join('var/lib/hangar/workflows.json'),
    backupStatusFile: join('var/lib/hangar/backups.json'),
    toolStateFile: join('var/lib/hangar/tool.json'),
    infraKnownHosts: join('var/lib/hangar/known_hosts'),

    srv,
    appDir: (app: string) => join('srv/hangar/apps', app),
    envDir,
    releasesDir: (id: EnvId) => `${envDir(id)}${sep(root)}releases`,
    releaseDir: (id: EnvId, release: string) => `${envDir(id)}${sep(root)}releases${sep(root)}${assertRelease(release)}`,
    currentLink: (id: EnvId) => `${envDir(id)}${sep(root)}current`,
    sharedDir,
    envFile: (id: EnvId) => `${sharedDir(id)}${sep(root)}.env`,
    envMigrateFile: (id: EnvId) => `${sharedDir(id)}${sep(root)}.env.migrate`,
    ecosystemFile: (id: EnvId) => `${sharedDir(id)}${sep(root)}ecosystem.config.cjs`,
    logsDir: (id: EnvId) => `${sharedDir(id)}${sep(root)}logs`,

    backups,
    backupEnvDir,
    backupDailyDir: (id: EnvId) => `${backupEnvDir(id)}${sep(root)}daily`,
    backupWeeklyDir: (id: EnvId) => `${backupEnvDir(id)}${sep(root)}weekly`,
    snapshotsDir: (id: EnvId) => `${backupEnvDir(id)}${sep(root)}snapshots`,
    envBackupsDir: (id: EnvId) => `${backupEnvDir(id)}${sep(root)}env`,
    systemBackupsDir: join('var/backups/hangar/_system'),

    acmeRoot: join('var/www/hangar/acme'),
    maintenanceDir: join('var/www/hangar'),
    maintenancePage: join('var/www/hangar/maintenance.html'),
    nginxSitesAvailable: join('etc/nginx/sites-available'),
    nginxSitesEnabled: join('etc/nginx/sites-enabled'),
    vhostFile: (vhost: string) => join('etc/nginx/sites-available', `hangar-${vhost}.conf`),
    vhostLink: (vhost: string) => join('etc/nginx/sites-enabled', `hangar-${vhost}.conf`),
    nginxConfD: join('etc/nginx/conf.d'),
    nginxGlobalConf: join('etc/nginx/conf.d/hangar.conf'),
    nginxLogDir: join('var/log/nginx'),
    nginxAccessLog: (vhost: string) => join('var/log/nginx', `hangar-${vhost}.access.log`),
    nginxErrorLog: (vhost: string) => join('var/log/nginx', `hangar-${vhost}.error.log`),
    letsencryptDir: join('etc/letsencrypt'),
    letsencryptLive: (cert: string) => join('etc/letsencrypt/live', cert),
    selfSignedDir: (cert: string) => join('etc/ssl/hangar', cert),

    sudoersFile: join('etc/sudoers.d/hangar'),
    panelSudoersFile: join('etc/sudoers.d/hangar-panel'),
    cronFile: join('etc/cron.d/hangar'),
    fail2banJail: join('etc/fail2ban/jail.d/hangar.conf'),
    sshDropin: join('etc/ssh/sshd_config.d/01-hangar.conf'),
    sshDropinOld: join('etc/ssh/sshd_config.d/99-hardening.conf'),
    sshSocketDropin: join('etc/systemd/system/ssh.socket.d/hangar.conf'),
    autoUpgrades: join('etc/apt/apt.conf.d/20auto-upgrades'),
    ufwDefaults: join('etc/default/ufw'),
    passwdFile: join('etc/passwd'),
    shadowFile: join('etc/shadow'),
    logrotateFile: join('etc/logrotate.d/hangar'),

    appsHome: join('home', APPS_USER),
    deployHome: join('home', DEPLOY_USER),
    deployAuthorizedKeys: join('home', DEPLOY_USER, '.ssh/authorized_keys'),
    sshHostKey: join('etc/ssh/ssh_host_ed25519_key.pub'),
  };
}

function sep(root: string): string {
  return root === '/' ? '/' : path.sep;
}

/** Rutas reales del servidor. */
export const SERVER_PATHS = createPaths('/');
