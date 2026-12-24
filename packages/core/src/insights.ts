/**
 * Consultas de solo lectura para `hangar deploys`, `backup list`, `system` y `audit`, que usa el
 * panel (plan 2.3) a través de `hangar … --json`. Nada de esto cambia el sistema.
 */
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readAudit, type AuditEntry } from './audit';
import { findUnit, getApp, loadConfig, type ConfigModel } from './config/load';
import { updateLookup, updateNotice, type UpdateLookup, type UpdateNotice } from './selfupdate';
import { outdatedWorkflows } from './workflows';
import { listDir } from './fsx';
import { RE, type Ref } from './naming';
import { idOf } from './vars';
import { readState, type DeployRecord } from './state';
import { query, type Sys } from './sys';
import { VERSION } from './version';
import { readBackupStatus } from './backups';

// ---------------------------------------------------------------------------- deploys

export interface DeployHistory {
  ref: string;
  deploys: DeployRecord[];
}

/** Historial de deploys, promociones y rollbacks de un entorno (los 50 más recientes). */
export async function deployHistory(sys: Sys, model: ConfigModel, ref: Ref): Promise<DeployHistory> {
  const u = findUnit(model, ref, 'prod');
  const state = await readState(sys);
  return { ref: u.ref, deploys: state.units[u.vhost]?.deploys ?? [] };
}

// ---------------------------------------------------------------------------- backups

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

/** Respaldos locales por entorno, del más nuevo al más viejo. */
export async function backupList(sys: Sys, model: ConfigModel, app?: string): Promise<BackupList> {
  const apps = app ? [getApp(model, app)] : [...model.apps.values()];
  const files: BackupFile[] = [];
  for (const a of apps) {
    for (const u of a.units) {
      const id = idOf(u);
      const dirs: [BackupFile['kind'], string][] = [
        ['daily', sys.paths.backupDailyDir(id)],
        ['weekly', sys.paths.backupWeeklyDir(id)],
        ['snapshot', sys.paths.snapshotsDir(id)],
        ['env', sys.paths.envBackupsDir(id)],
      ];
      for (const [kind, dir] of dirs) {
        for (const name of await listDir(dir)) {
          const st = await fs.stat(path.join(dir, name)).catch(() => undefined);
          if (st?.isFile()) files.push({ ref: u.ref, kind, file: name, size: st.size, at: st.mtime.toISOString() });
        }
      }
    }
  }
  files.sort((x, y) => y.at.localeCompare(x.at) || x.ref.localeCompare(y.ref));
  const status = await readBackupStatus(sys).catch(() => undefined);
  return {
    files,
    ...(status?.last_run ? { last_run: { at: status.last_run, ok: status.ok ?? false, ...(status.remote ? { remote_ok: status.remote.ok } : {}) } } : {}),
  };
}

// ---------------------------------------------------------------------------- servidor

export interface SystemInfo {
  hostname: string;
  uptime_s: number;
  load: number[];
  cpus: number;
  memory: { total_mb: number; used_mb: number; percent: number };
  disk?: { total_gb: number; used_gb: number; percent: number };
  versions: { hangar: string; node_tool: string; nginx?: string; os?: string };
  /** Versión nueva de hangar según la última consulta diaria de doctor (D-109). */
  update?: UpdateNotice;
  /** Cuándo se buscó por última vez y si falló (D-125). */
  update_check?: UpdateLookup;
  /** Apps que despliegan con un workflow antiguo (D-107). */
  workflows_outdated?: string[];
}

/** CPU, RAM, disco y versiones (plan 2.3, GET /api/system). */
export async function systemInfo(sys: Sys): Promise<SystemInfo> {
  const total = os.totalmem();
  const used = total - os.freemem();
  const mb = (n: number) => Math.round(n / 1_048_576);
  let disk: SystemInfo['disk'];
  try {
    const st = await fs.statfs(sys.paths.root);
    const t = st.blocks * st.bsize;
    const u = t - st.bavail * st.bsize;
    disk = { total_gb: Math.round((t / 1e9) * 10) / 10, used_gb: Math.round((u / 1e9) * 10) / 10, percent: t > 0 ? Math.round((u / t) * 100) : 0 };
  } catch {
    disk = undefined;
  }
  const nginx = await query(sys, 'nginx', ['-v']).catch(() => undefined);
  const nginxVersion = /nginx\/(\S+)/.exec(`${nginx?.stderr ?? ''}${nginx?.stdout ?? ''}`)?.[1];
  const release = await fs.readFile(path.join(sys.paths.root, 'etc', 'os-release'), 'utf8').catch(() => '');
  const osName = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(release)?.[1];
  const update = await updateNotice(sys).catch(() => undefined);
  const lookup = await updateLookup(sys).catch(() => ({}));
  const outdated = await outdatedApps(sys);
  return {
    hostname: os.hostname(),
    uptime_s: Math.round(os.uptime()),
    load: os.loadavg().map((n) => Math.round(n * 100) / 100),
    cpus: os.cpus().length,
    memory: { total_mb: mb(total), used_mb: mb(used), percent: Math.round((used / total) * 100) },
    ...(disk ? { disk } : {}),
    versions: { hangar: VERSION, node_tool: process.versions.node, ...(nginxVersion ? { nginx: nginxVersion } : {}), ...(osName ? { os: osName } : {}) },
    ...(update ? { update } : {}),
    update_check: lookup,
    ...(outdated.length > 0 ? { workflows_outdated: outdated } : {}),
  };
}

/** Apps del registro con un workflow antiguo (las borradas no cuentan). */
async function outdatedApps(sys: Sys): Promise<string[]> {
  const refs = await outdatedWorkflows(sys).catch(() => []);
  if (refs.length === 0) return [];
  const model = await loadConfig(sys.paths).catch(() => undefined);
  const apps = new Set(refs.map((r) => r.split(/[@/]/)[0]!));
  return [...apps].filter((a) => !model || model.apps.has(a)).sort();
}

// ---------------------------------------------------------------------------- auditoría

export interface AuditQuery {
  app?: string;
  user?: string;
  command?: string;
  origin?: string;
  limit?: number;
}

function touchesApp(e: AuditEntry, app: string): boolean {
  const a = e.args;
  for (const key of ['app', 'ref', 'project', 'from', 'to']) {
    const v = a[key];
    if (typeof v === 'string' && (v === app || v.startsWith(`${app}@`) || v.startsWith(`${app}/`))) return true;
  }
  return Array.isArray(a.apps) && a.apps.includes(app);
}

/** Entradas de audit.log, la más reciente primero, con filtros. */
export async function auditQuery(sys: Sys, q: AuditQuery = {}): Promise<AuditEntry[]> {
  if (q.app && !RE.name.test(q.app)) return [];
  const all = await readAudit(sys, { limit: 100_000 });
  const limit = Math.min(Math.max(q.limit ?? 200, 1), 2000);
  return all
    .filter((e) => (!q.user || e.user === q.user) && (!q.command || e.command === q.command) && (!q.origin || e.origin === q.origin) && (!q.app || touchesApp(e, q.app)))
    .reverse()
    .slice(0, limit);
}
