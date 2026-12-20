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
  /** Apps que despliegan con un workflow antiguo. */
  workflows_outdated?: string[];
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
