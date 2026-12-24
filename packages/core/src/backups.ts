/**
 * Backups (plan 1.7, especificación 10): dumps diarios y semanales por entorno, copias cifradas
 * de los `.env` y de los certificados, y copia externa con rclone (remoto `crypt`). La
 * restauración completa (`backup restore --all`) recupera un servidor nuevo desde esa copia.
 *
 * Nombres: daily/YYYYMMDD.sql.gz y weekly/YYYYMMDD.sql.gz (fecha UTC), env/<fecha>-<motivo>.env.age,
 * _system/certs/YYYYMMDD-certs.tar.gz.age.
 */
import { APPS_USER } from './naming';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { audited } from './audit';
import type { ConfigModel } from './config/load';
import type { ResolvedEnv } from './config/types';
import { ForbiddenError, HangarError } from './errors';
import { ensureDir, exists, listDir, readText, writeFile } from './fsx';
import { databaseExists, dumpDatabase, restoreDatabase, rootExec, rootQuery, sqlId } from './mysql';
import { readState, unitState, updateState, type State } from './state';
import { mutate, query, record, type Sys } from './sys';
import { ageRecipient, backupEnvFile, idOf } from './vars';

export const ENV_KEEP_DAYS = 30;
export const CERTS_KEEP = 4;
const CERTS_EVERY_DAYS = 7;

export function dayStamp(d: Date): string {
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}

function daysBetween(a: string, b: string): number {
  const parse = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  return Math.round((parse(b) - parse(a)) / 86_400_000);
}

/** Archivos con fecha al inicio del nombre, del más viejo al más nuevo. */
async function dated(dir: string, suffix: string): Promise<string[]> {
  return (await listDir(dir)).filter((n) => /^\d{8}/.test(n) && n.endsWith(suffix)).sort();
}

async function pruneByCount(sys: Sys, dir: string, suffix: string, keep: number): Promise<string[]> {
  const files = await dated(dir, suffix);
  const drop = files.slice(0, Math.max(0, files.length - keep));
  for (const f of drop) {
    record(sys, { action: 'remove', target: path.join(dir, f), detail: 'retención' });
    if (!sys.dryRun) await fs.rm(path.join(dir, f), { force: true });
  }
  return drop;
}

// ---------------------------------------------------------------------------
// Estado de los backups (/var/lib/hangar/backups.json), lo lee doctor
// ---------------------------------------------------------------------------

export interface BackupStatus {
  last_run?: string;
  ok?: boolean;
  errors: string[];
  remote?: { at: string; ok: boolean; error?: string };
  /** Último dump diario correcto por unidad (vhost). */
  units: Record<string, { at: string; file: string }>;
}

export async function readBackupStatus(sys: Sys): Promise<BackupStatus> {
  const text = await readText(sys.paths.backupStatusFile);
  if (!text?.trim()) return { errors: [], units: {} };
  const data = JSON.parse(text) as Partial<BackupStatus>;
  return { ...data, errors: data.errors ?? [], units: data.units ?? {} };
}

async function writeBackupStatus(sys: Sys, s: BackupStatus): Promise<void> {
  await writeFile(sys, sys.paths.backupStatusFile, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o640 });
}

/**
 * Un respaldo diario borrado a mano deja de contar como el último correcto: queda el más nuevo que
 * exista, o ninguno, para que doctor avise si el entorno se quedó sin respaldo reciente (D-124).
 */
export async function forgetBackup(sys: Sys, u: ResolvedEnv, file: string): Promise<void> {
  const status = await readBackupStatus(sys);
  if (status.units[u.vhost]?.file !== file || sys.dryRun) return;
  const dir = sys.paths.backupDailyDir(idOf(u));
  const newest = (await dated(dir, '.sql.gz')).map((n) => path.join(dir, n)).filter((f) => f !== file).at(-1);
  if (newest) status.units[u.vhost] = { at: (await fs.stat(newest)).mtime.toISOString(), file: newest };
  else delete status.units[u.vhost];
  await writeBackupStatus(sys, status);
}

// ---------------------------------------------------------------------------
// backup run
// ---------------------------------------------------------------------------

export interface BackupRunReport {
  ok: boolean;
  databases: { ref: string; file?: string; weekly?: string; skipped?: string }[];
  envs: string[];
  /** Archivos de las carpetas compartidas (D-117). */
  files: { ref: string; file: string; dirs: string[] }[];
  certs?: string;
  remote?: { ok: boolean; error?: string; skipped?: string };
  pruned: number;
  errors: string[];
}

function unitsWithState(model: ConfigModel, state: State): ResolvedEnv[] {
  return [...model.apps.values()].flatMap((a) => a.units).filter((u) => state.units[u.vhost]);
}

async function dbBackupFor(sys: Sys, u: ResolvedEnv, state: State, today: string, report: BackupRunReport, status: BackupStatus): Promise<void> {
  const id = idOf(u);
  const database = state.units[u.vhost]?.database ?? u.database;
  if (!database) return;
  if (!u.backups.daily) {
    report.databases.push({ ref: u.ref, skipped: 'backups.daily: false' });
    return;
  }
  const dailyDir = sys.paths.backupDailyDir(id);
  await ensureDir(sys, dailyDir, { mode: 0o700, owner: 'root', group: 'root' });
  const file = path.join(dailyDir, `${today}.sql.gz`);
  const entry: BackupRunReport['databases'][number] = { ref: u.ref, file };
  if (!(await exists(file))) await dumpDatabase(sys, database, file);
  status.units[u.vhost] = { at: sys.now().toISOString(), file };
  if (sys.now().getUTCDay() === 0) {
    const weeklyDir = sys.paths.backupWeeklyDir(id);
    await ensureDir(sys, weeklyDir, { mode: 0o700, owner: 'root', group: 'root' });
    const weekly = path.join(weeklyDir, `${today}.sql.gz`);
    if (!(await exists(weekly))) {
      record(sys, { action: 'write', target: weekly, detail: 'copia semanal' });
      if (!sys.dryRun) await fs.copyFile(file, weekly);
    }
    entry.weekly = weekly;
    report.pruned += (await pruneByCount(sys, weeklyDir, '.sql.gz', u.backups.keep_weekly)).length;
  }
  report.pruned += (await pruneByCount(sys, dailyDir, '.sql.gz', u.backups.keep_daily)).length;
  report.databases.push(entry);
}

/** Script fijo: los nombres de carpeta van como argumentos posicionales. */
const FILES_SCRIPT = 'set -o pipefail; out="$1"; dir="$2"; shift 2; umask 077; tar -czf "$out.partial" -C "$dir" -- "$@" && mv -f "$out.partial" "$out" || { rm -f "$out.partial"; exit 1; }';
export const FILES_SUFFIX = '.files.tar.gz';

/**
 * Archivos de las carpetas compartidas (`shared_dirs`, D-117): un tar.gz por día junto al dump de la
 * base, con la misma retención. Son datos de la app (fotos, comprobantes), no se pueden regenerar.
 */
async function filesBackupFor(sys: Sys, u: ResolvedEnv, today: string, report: BackupRunReport): Promise<void> {
  if (u.shared_dirs.length === 0 || !u.backups.daily) return;
  const id = idOf(u);
  const present: string[] = [];
  for (const d of u.shared_dirs) if (await exists(path.join(sys.paths.sharedDir(id), ...d.split('/')))) present.push(d);
  if (present.length === 0) return;
  const dailyDir = sys.paths.backupDailyDir(id);
  await ensureDir(sys, dailyDir, { mode: 0o700, owner: 'root', group: 'root' });
  const file = path.join(dailyDir, `${today}${FILES_SUFFIX}`);
  if (!(await exists(file))) {
    const r = await mutate(sys, 'bash', ['-c', FILES_SCRIPT, 'hangar-files', file, sys.paths.sharedDir(id), ...present], {}, `respaldo de ${present.join(', ')}`);
    if (r.exitCode !== 0) throw new HangarError(`no se pudo respaldar ${present.join(', ')}: ${r.stderr.trim()}`);
  }
  report.files.push({ ref: u.ref, file, dirs: present });
  if (sys.now().getUTCDay() === 0) {
    const weeklyDir = sys.paths.backupWeeklyDir(id);
    await ensureDir(sys, weeklyDir, { mode: 0o700, owner: 'root', group: 'root' });
    const weekly = path.join(weeklyDir, `${today}${FILES_SUFFIX}`);
    if (!(await exists(weekly))) {
      record(sys, { action: 'write', target: weekly, detail: 'copia semanal de archivos' });
      if (!sys.dryRun) await fs.copyFile(file, weekly);
    }
    report.pruned += (await pruneByCount(sys, weeklyDir, FILES_SUFFIX, u.backups.keep_weekly)).length;
  }
  report.pruned += (await pruneByCount(sys, dailyDir, FILES_SUFFIX, u.backups.keep_daily)).length;
}

async function envBackupFor(sys: Sys, u: ResolvedEnv, today: string, report: BackupRunReport): Promise<void> {
  const id = idOf(u);
  if (!(await exists(sys.paths.envFile(id)))) return;
  const dir = sys.paths.envBackupsDir(id);
  const files = await dated(dir, '.env.age');
  if (!files.some((f) => f.startsWith(today) && f.endsWith('-daily.env.age'))) {
    const out = await backupEnvFile(sys, id, 'daily');
    if (out) report.envs.push(out);
  }
  for (const f of files) {
    if (daysBetween(f.slice(0, 8), today) > ENV_KEEP_DAYS) {
      record(sys, { action: 'remove', target: path.join(dir, f), detail: 'retención' });
      if (!sys.dryRun) await fs.rm(path.join(dir, f), { force: true });
      report.pruned++;
    }
  }
}

/** Script fijo: los datos van como argumentos posicionales. */
const CERTS_SCRIPT = 'set -o pipefail; out="$1"; rec="$2"; etc="$3"; shift 3; umask 077; tar -czf - -C "$etc" "$@" | age -r "$rec" -o "$out.partial" && mv -f "$out.partial" "$out" || { rm -f "$out.partial"; exit 1; }';
const CERTS_RESTORE_SCRIPT = 'set -o pipefail; in="$1"; key="$2"; etc="$3"; age -d -i "$key" "$in" | tar -xzf - -C "$etc"';

function certsDir(sys: Sys): string {
  return path.join(sys.paths.systemBackupsDir, 'certs');
}

async function certsBackup(sys: Sys, today: string): Promise<string | undefined> {
  const etc = sys.paths.join('etc');
  const items = [];
  if (await exists(sys.paths.letsencryptDir)) items.push('letsencrypt');
  if (await exists(sys.paths.join('etc/ssl/hangar'))) items.push('ssl/hangar');
  if (items.length === 0) return undefined;
  const dir = certsDir(sys);
  const last = (await dated(dir, '.tar.gz.age')).at(-1);
  const lastDay = last ? /^(\d{8})/.exec(last)?.[1] : undefined;
  if (lastDay && daysBetween(lastDay, today) < CERTS_EVERY_DAYS) return undefined;
  const recipient = await ageRecipient(sys);
  if (!recipient) throw new HangarError(`no hay clave age (${sys.paths.secretFile('backup.age.key')}): no se respaldan los certificados`);
  await ensureDir(sys, dir, { mode: 0o700, owner: 'root', group: 'root' });
  const out = path.join(dir, `${today}-certs.tar.gz.age`);
  const r = await mutate(sys, 'bash', ['-c', CERTS_SCRIPT, 'hangar-certs', out, recipient, etc, ...items], {}, 'respaldo cifrado de certificados');
  if (r.exitCode !== 0) throw new HangarError(`no se pudo respaldar los certificados: ${r.stderr.trim()}`);
  await pruneByCount(sys, dir, '.tar.gz.age', CERTS_KEEP);
  return out;
}

function rcloneConfig(sys: Sys): string {
  return sys.paths.secretFile('rclone.conf');
}

function remoteJoin(remote: string, ...parts: string[]): string {
  return [remote.replace(/\/+$/, ''), ...parts].join('/');
}

/**
 * Copia externa: `rclone sync` por carpeta (daily, weekly, env y certs), solo de las que tienen
 * archivos en el servidor. Así la retención se refleja afuera, pero un servidor nuevo (con las
 * carpetas vacías) nunca borra la copia externa. Los snapshots antes de migrar no salen del VPS.
 */
async function remoteSync(sys: Sys, remote: string, units: ResolvedEnv[]): Promise<void> {
  if (!(await exists(rcloneConfig(sys)))) throw new HangarError(`falta ${rcloneConfig(sys)} para la copia externa`);
  const pairs: [string, string][] = [];
  for (const u of units) {
    const id = idOf(u);
    const rel = path.relative(sys.paths.backups, sys.paths.backupEnvDir(id)).split(path.sep);
    for (const [local, sub] of [
      [sys.paths.backupDailyDir(id), 'daily'],
      [sys.paths.backupWeeklyDir(id), 'weekly'],
      [sys.paths.envBackupsDir(id), 'env'],
    ] as const) {
      if ((await listDir(local)).length > 0) pairs.push([local, remoteJoin(remote, ...rel, sub)]);
    }
  }
  if ((await listDir(certsDir(sys))).length > 0) pairs.push([certsDir(sys), remoteJoin(remote, '_system', 'certs')]);
  for (const [local, dest] of pairs) {
    const r = await mutate(sys, 'rclone', ['sync', local, dest, '--config', rcloneConfig(sys), '--quiet'], { timeoutMs: 3_600_000 });
    if (r.exitCode !== 0) throw new HangarError(`rclone sync ${local} falló: ${r.stderr.trim().split('\n').slice(-3).join('\n')}`);
  }
}

/** `hangar backup run`: lo corre cron cada día (backups.hour). Idempotente en el mismo día. */
export async function backupRun(sys: Sys, model: ConfigModel): Promise<BackupRunReport> {
  return audited(sys, 'backup run', {}, async () => {
    const state = await readState(sys);
    const today = dayStamp(sys.now());
    const status = await readBackupStatus(sys);
    const report: BackupRunReport = { ok: true, databases: [], envs: [], files: [], pruned: 0, errors: [] };
    const units = unitsWithState(model, state);
    const mysql = model.server.modules?.mysql !== false;
    for (const u of units) {
      try {
        if (mysql) await dbBackupFor(sys, u, state, today, report, status);
      } catch (e) {
        report.errors.push(`${u.ref}: ${(e as Error).message}`);
      }
      try {
        await filesBackupFor(sys, u, today, report);
      } catch (e) {
        report.errors.push(`${u.ref} (archivos): ${(e as Error).message}`);
      }
      try {
        await envBackupFor(sys, u, today, report);
      } catch (e) {
        report.errors.push(`${u.ref} (.env): ${(e as Error).message}`);
      }
    }
    try {
      const certs = await certsBackup(sys, today);
      if (certs) report.certs = certs;
    } catch (e) {
      report.errors.push(`certificados: ${(e as Error).message}`);
    }
    const remote = model.server.backups?.remote;
    if (!remote) {
      report.remote = { ok: false, skipped: 'server.yml no tiene backups.remote' };
    } else {
      try {
        await remoteSync(sys, remote, units);
        report.remote = { ok: true };
      } catch (e) {
        report.remote = { ok: false, error: (e as Error).message };
        report.errors.push(`copia externa: ${(e as Error).message}`);
      }
    }
    report.ok = report.errors.length === 0;
    if (!sys.dryRun) {
      await writeBackupStatus(sys, {
        ...status,
        last_run: sys.now().toISOString(),
        ok: report.ok,
        errors: report.errors,
        ...(remote ? { remote: { at: sys.now().toISOString(), ok: Boolean(report.remote?.ok), ...(report.remote?.error ? { error: report.remote.error } : {}) } } : {}),
      });
    }
    return report;
  });
}

// ---------------------------------------------------------------------------
// backup restore --all
// ---------------------------------------------------------------------------

export interface RestoreAllReport {
  databases: { ref: string; from?: string; skipped?: string }[];
  envs: { ref: string; from?: string; skipped?: string }[];
  certs?: { from?: string; skipped?: string };
  next: string[];
}

const ENV_DECRYPT_SCRIPT = 'set -o pipefail; age -d -i "$1" "$2"';

async function hasTables(sys: Sys, database: string): Promise<boolean> {
  const rows = await rootQuery(sys, `SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${database.replace(/'/g, "''")}'`);
  return Number(rows[0]?.[0] ?? 0) > 0;
}

/**
 * `hangar backup restore --all`: baja la copia externa y recupera las bases, los `.env` y los
 * certificados de todas las apps del registro. Nunca pisa datos: una base con tablas, un `.env`
 * existente o certificados ya presentes se saltan. Después hay que correr `hangar apply --all`.
 */
export async function backupRestoreAll(sys: Sys, model: ConfigModel, opts: { yes?: boolean } = {}): Promise<RestoreAllReport> {
  if (!opts.yes && !sys.dryRun) throw new ForbiddenError('backup restore --all recupera bases, .env y certificados desde la copia externa: confirma con --yes');
  const remote = model.server.backups?.remote;
  if (!remote) throw new HangarError('server.yml no tiene backups.remote');
  if (!(await exists(rcloneConfig(sys)))) throw new HangarError(`falta ${rcloneConfig(sys)}: cópialo desde tu gestor de contraseñas`);
  const key = sys.paths.secretFile('backup.age.key');
  if (!(await exists(key))) throw new HangarError(`falta ${key}: copia la clave age original (la del servidor anterior)`);

  return audited(sys, 'backup restore --all', { remote }, async () => {
    await ensureDir(sys, sys.paths.backups, { mode: 0o750 });
    const dl = await mutate(sys, 'rclone', ['copy', remote, sys.paths.backups, '--config', rcloneConfig(sys), '--quiet'], { timeoutMs: 6 * 3_600_000 });
    if (dl.exitCode !== 0) throw new HangarError(`no se pudo bajar la copia externa: ${dl.stderr.trim().split('\n').slice(-3).join('\n')}`);

    const report: RestoreAllReport = { databases: [], envs: [], next: [] };
    const units = [...model.apps.values()].flatMap((a) => a.units);
    for (const u of units) {
      const id = idOf(u);
      if (u.database && model.server.modules?.mysql !== false) {
        const candidates = [...(await dated(sys.paths.backupDailyDir(id), '.sql.gz')).map((n) => path.join(sys.paths.backupDailyDir(id), n)), ...(await dated(sys.paths.backupWeeklyDir(id), '.sql.gz')).map((n) => path.join(sys.paths.backupWeeklyDir(id), n))];
        const newest = candidates.sort((a, b) => path.basename(a).localeCompare(path.basename(b))).at(-1);
        if (!newest) report.databases.push({ ref: u.ref, skipped: 'sin backups' });
        else if ((await databaseExists(sys, u.database)) && (await hasTables(sys, u.database))) report.databases.push({ ref: u.ref, skipped: `la base ${u.database} ya tiene tablas` });
        else {
          await rootExec(sys, [`CREATE DATABASE IF NOT EXISTS ${sqlId(u.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`], `crear ${u.database}`);
          await restoreDatabase(sys, u.database, newest);
          report.databases.push({ ref: u.ref, from: newest });
          // La base la recreó hangar: consta como suya para el apply --all que sigue (D-099).
          if (!sys.dryRun) {
            const database = u.database;
            await updateState(sys, (s) => {
              const us = unitState(s, u.vhost);
              us.ref = u.ref;
              us.database = database;
              us.db_adopted = false;
            });
          }
        }
      }
      const envCopies = await dated(sys.paths.envBackupsDir(id), '.env.age');
      const newestEnv = envCopies.at(-1);
      if (!newestEnv) report.envs.push({ ref: u.ref, skipped: 'sin copias del .env' });
      else if (await exists(sys.paths.envFile(id))) report.envs.push({ ref: u.ref, skipped: 'ya existe el .env' });
      else {
        const src = path.join(sys.paths.envBackupsDir(id), newestEnv);
        const r = await query(sys, 'bash', ['-c', ENV_DECRYPT_SCRIPT, 'hangar-env', key, src]);
        if (r.exitCode !== 0) throw new HangarError(`no se pudo descifrar ${src} (¿es la clave age correcta?): ${r.stderr.trim()}`);
        await ensureDir(sys, sys.paths.envDir(id), { mode: 0o750, owner: APPS_USER, group: APPS_USER });
        await ensureDir(sys, sys.paths.sharedDir(id), { mode: 0o750, owner: APPS_USER, group: APPS_USER });
        await writeFile(sys, sys.paths.envFile(id), r.stdout, { mode: 0o600, owner: APPS_USER, group: APPS_USER, secret: true });
        report.envs.push({ ref: u.ref, from: src });
      }
    }

    const certs = (await dated(certsDir(sys), '.tar.gz.age')).at(-1);
    const live = await listDir(path.join(sys.paths.letsencryptDir, 'live'));
    if (!certs) report.certs = { skipped: 'sin respaldo de certificados' };
    else if (live.some((n) => n !== 'README')) report.certs = { skipped: 'ya hay certificados en /etc/letsencrypt/live' };
    else {
      const src = path.join(certsDir(sys), certs);
      const r = await mutate(sys, 'bash', ['-c', CERTS_RESTORE_SCRIPT, 'hangar-certs', src, key, sys.paths.join('etc')], {}, 'restaurar certificados');
      if (r.exitCode !== 0) throw new HangarError(`no se pudieron restaurar los certificados: ${r.stderr.trim()}`);
      report.certs = { from: src };
    }
    report.next = ['hangar apply --all --yes', 'Apunta los DNS a la IP nueva y actualiza los secrets <SERVIDOR>_HOST y <SERVIDOR>_KNOWN_HOSTS en GitHub', 'Vuelve a ejecutar el último workflow de cada app'];
    return report;
  });
}
