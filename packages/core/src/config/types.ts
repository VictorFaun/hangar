/** Tipos de la configuración: archivos tal como se escriben (Raw*) y entornos ya resueltos. */

export type UnitType = 'api' | 'static';
export type CertMode = 'letsencrypt' | 'letsencrypt-staging' | 'self-signed';
export type AlertChannel = 'telegram' | 'email' | 'both' | 'none';

export interface RawNginxLocation {
  max_body_size?: string;
  proxy_timeout?: string;
  rate_limit?: string;
  rate_limit_burst?: number;
  basic_auth?: boolean;
  allow_ips?: string[];
  websockets?: boolean;
  headers?: Record<string, string>;
  cache_static?: boolean;
}

export interface RawNginx extends RawNginxLocation {
  cors_origins?: 'auto' | string[];
  redirects?: Record<string, string>;
  noindex?: boolean;
  locations?: Record<string, RawNginxLocation>;
  extra?: string;
  template?: string;
}

export interface RawMigrations {
  tool?: 'command' | 'sql' | 'none';
  command?: string;
  status_command?: string;
  auto?: boolean;
  timeout?: string;
  dir?: string;
}

export interface RawData {
  sanitize?: string;
  seed?: string;
}

export interface RawBackups {
  daily?: boolean;
  keep_daily?: number;
  keep_weekly?: number;
}

/** Campos de entorno, válidos también en `defaults` y en componentes. */
export interface RawEnvSettings {
  aliases?: string[];
  redirect_aliases?: boolean;
  /** Rutas que los alias siguen sirviendo en vez de redirigir (D-119). */
  redirect_except?: string[];
  branch?: string;
  deploy?: 'auto' | 'manual';
  protected?: boolean;
  enabled?: boolean;
  port?: number | 'auto';
  instances?: number;
  memory_limit?: string;
  database?: string;
  vars?: Record<string, string | number | boolean>;
  public_config?: Record<string, unknown>;
  nginx?: RawNginx;
  backups?: RawBackups;
  reset?: 'daily' | 'weekly';
  keep_releases?: number;
  migrations?: RawMigrations;
}

/** Cómo compila GitHub Actions la unidad (D-116). Lo usa `hangar ci setup` al generar el workflow. */
export interface RawCi {
  build?: boolean;
  build_command?: string;
  output?: string;
  working_directory?: string;
  test_command?: string;
}

export interface RawUnitFields {
  type?: UnitType;
  repo?: string;
  node?: string | number;
  ci?: RawCi;
  /** Carpetas de la API que se conservan entre releases (D-117), relativas a la release. */
  shared_dirs?: string[];
  healthcheck?: string;
  spa?: boolean;
  public_config_path?: string;
  migrations?: RawMigrations;
  data?: RawData;
}

export interface RawAppEnv extends RawEnvSettings {
  domain?: string;
}

export interface RawApp extends RawUnitFields {
  schema_version?: number;
  name: string;
  type: UnitType;
  defaults?: RawEnvSettings;
  environments: Record<string, RawAppEnv | null>;
}

export interface RawComponent extends RawUnitFields, RawEnvSettings {
  type: UnitType;
  path?: string;
}

export interface RawProjectEnv extends Omit<RawEnvSettings, 'aliases'> {
  domains?: Record<string, string>;
  aliases?: Record<string, string[]>;
  [component: string]: unknown;
}

export interface RawProject {
  schema_version?: number;
  name: string;
  base_domain?: string;
  routing?: 'subdomains' | 'same-domain';
  api_path?: string;
  /** same-domain con una API (D-118): rutas que van a la API tal cual, sin quitarles el prefijo. */
  api_paths?: string[];
  components: Record<string, RawComponent>;
  defaults?: RawEnvSettings;
  environments: Record<string, RawProjectEnv | null>;
}

export type RawRegistry = RawApp | RawProject;

export function isProject(r: RawRegistry): r is RawProject {
  return typeof r === 'object' && r !== null && 'components' in r && r.components !== undefined;
}

export interface ServerConfig {
  schema_version: number;
  server: {
    name: string;
    admin_user: string;
    admin_keys?: string[];
    ssh_port?: number;
    email: string;
    timezone: string;
    public_ip?: string | string[];
  };
  ports?: { range?: [number, number] };
  certs?: { mode?: CertMode };
  dns?: { check?: boolean };
  alerts?: {
    channel?: AlertChannel;
    telegram?: { chat_id: string };
    email?: { to: string; from: string; smtp_host: string; smtp_port?: number; smtp_user?: string; smtp_secure?: boolean };
  };
  backups?: { hour?: string; keep_daily?: number; keep_weekly?: number; remote?: string };
  nginx?: RawNginxLocation;
  schedules?: { reset?: string };
  updates?: { source?: string };
  infra?: { repo?: string; branch?: string };
  panel?: { access?: 'tailscale' | 'ip'; domain?: string; allow_ips?: string[] };
  security?: Partial<Record<'ssh_keys_only' | 'ssh_root_key_only' | 'ssh_max_tries' | 'firewall' | 'fail2ban' | 'auto_updates', boolean>>;
  modules?: Record<string, boolean>;
}

// ---------------------------------------------------------------------------
// Configuración resuelta
// ---------------------------------------------------------------------------

export interface NginxLocation {
  max_body_size?: string;
  proxy_timeout?: string;
  rate_limit?: string;
  rate_limit_burst?: number;
  basic_auth?: boolean;
  allow_ips?: string[];
  websockets?: boolean;
  headers?: Record<string, string>;
  cache_static?: boolean;
}

export interface NginxSettings {
  max_body_size: string;
  proxy_timeout: string;
  rate_limit?: string;
  rate_limit_burst: number;
  cors_origins: string[];
  basic_auth: boolean;
  allow_ips: string[];
  websockets: boolean;
  headers: Record<string, string>;
  redirects: Record<string, string>;
  cache_static: boolean;
  noindex: boolean;
  locations: Record<string, NginxLocation>;
  extra?: string;
  template?: string;
}

export interface Migrations {
  tool: 'command' | 'sql' | 'none';
  command?: string;
  status_command?: string;
  auto: boolean;
  timeout: string;
  dir: string;
}

/** API servida bajo una ruta del dominio de la web (`routing: same-domain`). */
export interface ApiMount {
  path: string;
  component: string;
  vhost: string;
  ref: string;
}

/** Configuración final de una unidad en un entorno. */
export interface ResolvedEnv {
  /** `<app>@<env>` o `<proyecto>/<componente>@<env>`. */
  ref: string;
  app: string;
  project?: string;
  component?: string;
  unit: string;
  env: string;
  vhost: string;
  file: string;

  type: UnitType;
  repo?: string;
  node: string;
  /** Sección ci: del registro (D-116); vacía si no se configuró. */
  ci: RawCi;
  /** Carpetas que se conservan entre releases (D-117): viven en shared/ y cada release las enlaza. */
  shared_dirs: string[];
  healthcheck: string;
  spa: boolean;
  public_config_path: string;

  /** Dominio propio. Vacío en APIs servidas bajo la web con same-domain. */
  domain?: string;
  aliases: string[];
  redirect_aliases: boolean;
  redirect_except: string[];
  /** URL pública (https://dominio o https://web/ruta). */
  url?: string;

  branch?: string;
  deploy: 'auto' | 'manual';
  protected: boolean;
  enabled: boolean;
  port: number | 'auto';
  instances: number;
  memory_limit: string;
  database?: string;
  vars: Record<string, string>;
  public_config?: Record<string, unknown>;
  nginx: NginxSettings;
  backups: { daily: boolean; keep_daily: number; keep_weekly: number };
  reset?: 'daily' | 'weekly';
  keep_releases: number;
  migrations: Migrations;
  data: RawData;

  /** Si es una API montada bajo la web (same-domain): ruta y vhost de la web. */
  mountedAt?: { path: string; webVhost: string; webComponent: string; /** `api_paths` (D-118): rutas que van a la API sin quitarles el prefijo. */ keep?: string[] };
  /** Si es la web de un proyecto same-domain: APIs que sirve bajo sus rutas. */
  apiMounts: ApiMount[];
}

export interface ResolvedApp {
  name: string;
  file: string;
  isProject: boolean;
  routing: 'subdomains' | 'same-domain';
  components: string[];
  envNames: string[];
  units: ResolvedEnv[];
}
