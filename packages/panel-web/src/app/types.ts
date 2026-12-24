/** Formas de las respuestas de panel-api (salen de @hangar/core). */
export type Role = 'lector' | 'operador' | 'admin';

export interface Me {
  username: string;
  role: Role;
  csrf: string;
}

export interface StatusRow {
  ref: string;
  type: 'api' | 'static';
  domain?: string;
  port?: number;
  release?: string;
  state: string;
  cpu?: number;
  memory_mb?: number;
  restarts?: number;
  last_deploy?: string;
  last_result?: string;
}

export interface AppGroup {
  name: string;
  project: boolean;
  envs: { env: string; units: StatusRow[] }[];
}

export interface SystemInfo {
  hostname: string;
  uptime_s: number;
  load: number[];
  cpus: number;
  memory: { total_mb: number; used_mb: number; percent: number };
  disk?: { total_gb: number; used_gb: number; percent: number };
  versions: { hangar: string; node_tool: string; nginx?: string; os?: string };
  /** Versión nueva de hangar (última consulta diaria de doctor). blocked: por qué el panel no la instala. */
  update?: { latest: string; checked_at: string; blocked?: string };
  /** Última búsqueda que funcionó y, si la más nueva falló, el motivo. */
  update_check?: { checked_at?: string; error?: string; error_at?: string };
  /** Apps que despliegan con un workflow antiguo. */
  workflows_outdated?: string[];
}

/** Lo que hay que crear en GitHub para conectar el repo de una app (hangar ci setup, D-110). */
/** Sección ci: del registro (D-116). */
export interface CiValues {
  build?: boolean;
  build_command?: string;
  output?: string;
  working_directory?: string;
  test_command?: string;
}

export interface CiUnit {
  ref: string;
  component?: string;
  file: string;
  branches: string[];
  manualEnvs: string[];
  protectedEnvs: string[];
  type: 'api' | 'static';
  node: string;
  /** Lo que dice el registro (vacío: nunca se respondió el asistente). */
  ci: CiValues;
  /** Lo que usa el workflow. */
  build: Required<CiValues>;
  envs: { env: string; branch?: string; deploy: 'auto' | 'manual'; protected: boolean }[];
  yaml: string;
}

export interface CiSetup {
  app: string;
  repo?: string;
  server: string;
  prefix: string;
  secrets: { name: string; scope: 'repo' | 'production'; value?: string; note: string }[];
  environments: { name: string; note: string }[];
  units: CiUnit[];
  warnings: string[];
  keys: { app: string[]; server: string[] };
  last_deploy?: { ref: string; revision: number; repo: string; at: string };
}

/** Llaves de deploy recién creadas: las privadas llegan una sola vez. */
export interface AppKeys {
  app: string;
  replaced: boolean;
  keys: { scope: 'standard' | 'protected'; secret: string; privateKey?: string }[];
}

export type CheckLevel = 'ok' | 'warning' | 'error';

/** Informe del servidor (hangar report, D-111). */
export interface ServerReport {
  generated_at: string;
  server?: string;
  ok: boolean;
  counts: { errors: number; warnings: number; ok: number };
  doctor: { ok: boolean; checks: { id: string; level: CheckLevel; message: string }[] };
  summary: string;
  text: string;
}

export interface ServerSecret {
  name: string;
  set: boolean;
  note: string;
}

export interface UpdateCheck {
  from: string;
  to: string;
  check: { changelog: string; migrations: { file: string; applied: string[] }[]; vhosts: { file: string; diff: string }[] };
}

export interface ReleaseRow {
  release: string;
  date: string;
  commit?: string;
  branch?: string;
  promoted_from?: string;
  current: boolean;
}

export interface DeployRecord {
  release: string;
  commit?: string;
  branch?: string;
  at: string;
  result: 'ok' | 'reverted' | 'failed' | 'migration_failed';
  origin: string;
  actor: string;
  duration_ms?: number;
  message?: string;
  kind?: 'deploy' | 'promote' | 'rollback';
}

export interface EnvDetail {
  ref: string;
  status?: StatusRow;
  releases: ReleaseRow[];
  deploys: DeployRecord[];
  config: Record<string, unknown>;
}

export interface BackupFile {
  ref: string;
  kind: 'daily' | 'weekly' | 'snapshot' | 'env';
  file: string;
  size: number;
  at: string;
}

export interface BackupList {
  files: BackupFile[];
  last_run?: { at: string; ok: boolean; remote_ok?: boolean };
}

export interface AuditEntry {
  ts: string;
  origin: string;
  user: string;
  command: string;
  args: Record<string, unknown>;
  result: 'ok' | 'error' | 'reverted';
  error?: string;
  ip?: string;
}

/** Usuario del panel (D-114). */
export interface PanelUserRow {
  username: string;
  role: Role;
  created_at: string;
  last_login?: string;
  locked_until?: string;
  /** Todavía no entra por primera vez con su código. */
  totp_pending: boolean;
  me: boolean;
  locked: boolean;
}

/** 2FA de un usuario nuevo: se muestra una sola vez. */
export interface NewTotp {
  username: string;
  secret: string;
  uri: string;
  /** QR como data URL (PNG). */
  qr: string;
}

export interface PanelEvent {
  ts: string;
  username: string;
  ip: string;
  event: string;
  detail?: string;
}

export interface MigrateStatus {
  release: string;
  active: boolean;
  tool: string;
  unknown?: boolean;
  output?: string;
  applied: { name: string; applied_at?: string }[];
  pending: string[];
}

export interface ActionResult<T = unknown> {
  ok: boolean;
  result: T;
}

export interface VarsList {
  ref: string;
  vars: { key: string; source: 'hangar' | 'usuario'; value: string }[];
  registry: string[];
}

export interface PlannedChange {
  action: string;
  target: string;
  detail?: string;
  diff?: string;
}

export interface RegistryPreview {
  app: string;
  changes: PlannedChange[];
  dns: { domain: string; ok: boolean; addresses: string[] }[];
  ip?: string;
  domainsChanged: boolean;
  applyError?: string;
}

export interface NewAppInput {
  name: string;
  type: 'api' | 'static' | 'project';
  repo: string;
  webRepo?: string;
  routing?: 'subdomains' | 'same-domain';
  environments: { name: string; domain: string; apiDomain?: string; branch?: string; database?: string }[];
  migrations?: 'none' | 'sql' | 'command';
  migrationsCommand?: string;
}

/** Medidas de seguridad del servidor (D-112). default: sin elegir, hangar no la toca (D-113). */
export type MeasureSetting = 'default' | 'on' | 'off';

export interface SecurityMeasure {
  id: string;
  group: 'ssh' | 'network' | 'system';
  title: string;
  what: string;
  why: string;
  caution: string;
  setting: MeasureSetting;
  active: boolean;
  /** Inactiva y sin elegir: se recomienda activarla. */
  recommended: boolean;
  /** El comando que la cambia. */
  command: string;
  note?: string;
}

export interface SecurityStatus {
  server: string;
  admin: string;
  admin_has_keys: boolean;
  measures: SecurityMeasure[];
}

export interface SecurityChange {
  measure: string;
  setting: MeasureSetting;
  active_before: boolean;
  active_after: boolean;
  actions: string[];
  warnings: string[];
  confirm?: string;
  blocked?: string;
  applied: boolean;
  changed: boolean;
}
