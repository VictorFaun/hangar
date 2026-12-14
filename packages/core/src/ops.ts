/** Operación diaria: `hangar status`, `hangar logs` y `hangar cleanup` (plan 1.3 y 1.7). */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { audited } from './audit';
import { findUnits, getApp, type ConfigModel } from './config/load';
import type { ResolvedEnv } from './config/types';
import { cleanupReleases } from './deploy/release';
import { InvalidInputError } from './errors';
import { exists, listDir } from './fsx';
import { withEnvLock } from './lock';
import type { Ref } from './naming';
import { pm2List } from './pm2';
import { readState } from './state';
import { query, record, type Sys } from './sys';
import { idOf } from './vars';

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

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

/** `hangar status [app]`: una fila por entorno. */
export async function status(sys: Sys, model: ConfigModel, app?: string): Promise<StatusRow[]> {
  const apps = app ? [getApp(model, app)] : [...model.apps.values()].sort((a, b) => a.name.localeCompare(b.name));
  const state = await readState(sys);
  const procs = new Map((await pm2List(sys)).map((p) => [p.name, p]));
  const rows: StatusRow[] = [];
  for (const a of apps) {
    for (const u of a.units) {
      const s = state.units[u.vhost];
      const p = procs.get(u.vhost);
      let st: string;
      if (!s) st = 'sin aplicar';
      else if (s.paused) st = 'en pausa';
      else if (!s.current) st = 'sin deploy';
      else if (u.type === 'static') st = 'activa';
      else st = p ? p.status : 'sin proceso';
      rows.push({
        ref: u.ref,
        type: u.type,
        ...(u.domain ? { domain: u.domain } : u.mountedAt ? { domain: `${u.mountedAt.path} (bajo la web)` } : {}),
        ...(s?.port ? { port: s.port } : {}),
        ...(s?.current ? { release: s.current } : {}),
        state: st,
        ...(p && u.type === 'api' ? { cpu: p.cpu, memory_mb: Math.round(p.memory / 1048576), restarts: p.restarts } : {}),
        ...(s?.last_deploy ? { last_deploy: s.last_deploy.at, last_result: s.last_deploy.result } : {}),
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// logs
// ---------------------------------------------------------------------------

export interface LogFile {
  ref: string;
  kind: 'app' | 'app-error' | 'nginx' | 'nginx-error';
  file: string;
}

export function logFiles(sys: Sys, u: ResolvedEnv): LogFile[] {
  const out: LogFile[] = [];
  if (u.type === 'api') {
    out.push({ ref: u.ref, kind: 'app', file: path.join(sys.paths.logsDir(idOf(u)), 'out.log') });
    out.push({ ref: u.ref, kind: 'app-error', file: path.join(sys.paths.logsDir(idOf(u)), 'error.log') });
  }
  // Las APIs montadas bajo la web registran en el vhost de la web.
  const vhost = u.domain ? u.vhost : undefined;
  if (vhost) {
    out.push({ ref: u.ref, kind: 'nginx', file: path.join(sys.paths.nginxLogDir, `${vhost}.access.log`) });
    out.push({ ref: u.ref, kind: 'nginx-error', file: path.join(sys.paths.nginxLogDir, `${vhost}.error.log`) });
  }
  return out;
}

export interface LogsOptions {
  lines?: number;
  follow?: boolean;
  /** Solo los de la app (PM2) o solo los de Nginx. */
  only?: 'app' | 'nginx';
}

/**
 * `hangar logs <ref>`: muestra los logs de PM2 y Nginx del entorno con `tail` (con `-F` sigue
 * mostrando lo nuevo, también después de una rotación).
 */
export async function logs(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, opts: LogsOptions = {}): Promise<{ files: LogFile[]; output?: string }> {
  const lines = opts.lines ?? 100;
  if (!Number.isInteger(lines) || lines < 1 || lines > 100_000) throw new InvalidInputError('--lines debe ser un número entre 1 y 100000');
  const all = findUnits(model, ref).flatMap((u) => logFiles(sys, u));
  const wanted = all.filter((f) => !opts.only || (opts.only === 'app' ? f.kind.startsWith('app') : f.kind.startsWith('nginx')));
  const files: LogFile[] = [];
  for (const f of wanted) if (await exists(f.file)) files.push(f);
  if (files.length === 0) return { files };
  const args = ['-n', String(lines), ...(opts.follow ? ['-F'] : []), '--', ...files.map((f) => f.file)];
  const r = await query(sys, 'tail', args, opts.follow ? { stdio: 'inherit' } : {});
  return { files, ...(opts.follow ? {} : { output: r.stdout }) };
}

// ---------------------------------------------------------------------------
// cleanup
// ---------------------------------------------------------------------------

export const TMP_MAX_AGE_HOURS = 24;

export interface CleanupReport {
  tmp: string[];
  releases: { ref: string; removed: string[] }[];
  errors: string[];
}

/** `hangar cleanup`: borra lo viejo de tmp/ y las releases que sobran según keep_releases. */
export async function cleanup(sys: Sys, model: ConfigModel): Promise<CleanupReport> {
  return audited(sys, 'cleanup', {}, async () => {
    const report: CleanupReport = { tmp: [], releases: [], errors: [] };
    const limit = sys.now().getTime() - TMP_MAX_AGE_HOURS * 3_600_000;
    for (const name of await listDir(sys.paths.tmpDir)) {
      const full = path.join(sys.paths.tmpDir, name);
      const st = await fs.lstat(full).catch(() => undefined);
      if (!st || st.mtimeMs > limit) continue;
      record(sys, { action: 'remove', target: full, detail: 'temporal viejo' });
      if (!sys.dryRun) await fs.rm(full, { recursive: true, force: true });
      report.tmp.push(name);
    }
    const state = await readState(sys);
    for (const u of [...model.apps.values()].flatMap((a) => a.units)) {
      if (!state.units[u.vhost]?.current) continue;
      try {
        const removed = await withEnvLock(sys, u.vhost, () => cleanupReleases(sys, u));
        if (removed.length > 0) report.releases.push({ ref: u.ref, removed });
      } catch (e) {
        report.errors.push(`${u.ref}: ${(e as Error).message}`);
      }
    }
    return report;
  });
}
