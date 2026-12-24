/**
 * Migraciones (plan 1.11, especificación 9). Corren dentro de la release nueva, antes de
 * activarla, con el usuario MySQL de migraciones y con un snapshot previo de la base.
 * Herramientas: `sql` (ejecutor incluido, tabla `_hangar_migrations`), `command` y `none`.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ResolvedEnv } from '../config/types';
import { GateExit, HangarError, RevertedError } from '../errors';
import { ensureDir, listDir, readText, remove } from '../fsx';
import { snapshotName } from '../naming';
import { dumpDatabase, sqlAs, type Credentials } from '../mysql';
import { APPS_USER, ensureNodeVersion } from '../pm2';
import type { Sys } from '../sys';
import { mutate } from '../sys';
import { allEntries, idOf, readEnvFile, readMigrateEnv } from '../vars';

export const SNAPSHOTS_KEEP = 5;
const SQL_FILE = /^[A-Za-z0-9._-]+\.sql$/;

export const MIGRATIONS_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS `_hangar_migrations` (`name` VARCHAR(255) NOT NULL PRIMARY KEY, `checksum` CHAR(64) NOT NULL, `applied_at` DATETIME NOT NULL) ENGINE=InnoDB;';

/** Duración tipo `300s`, `5m` o número de segundos → milisegundos. */
export function durationMs(text: string): number {
  const m = /^(\d+)\s*(ms|s|m|h)?$/.exec(text.trim());
  if (!m) return 300_000;
  const n = Number(m[1]);
  return n * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2] as 'ms' | 's' | 'm' | 'h'] ?? 1000);
}

/** Credenciales del usuario de migraciones (shared/.env.migrate). */
export async function migrationCredentials(sys: Sys, u: ResolvedEnv): Promise<Credentials & { database: string }> {
  const m = await readMigrateEnv(sys, idOf(u));
  if (!m?.DB_USER || !m.DB_PASSWORD || !m.DB_NAME) throw new HangarError(`${u.ref} no tiene .env.migrate: corre hangar apply ${u.ref}`);
  return { user: m.DB_USER, password: m.DB_PASSWORD, host: m.DB_HOST ?? '127.0.0.1', port: m.DB_PORT ?? '3306', database: m.DB_NAME };
}

/** Variables para comandos de la app (migrar, anonimizar, datos de ejemplo): .env + vars, con DB_* del usuario indicado. */
export async function commandEnv(sys: Sys, u: ResolvedEnv, useMigrationUser: boolean): Promise<Record<string, string>> {
  const f = await readEnvFile(sys, idOf(u));
  const env: Record<string, string> = { ...(f ? allEntries(f) : {}), ...u.vars };
  if (useMigrationUser) {
    const m = await readMigrateEnv(sys, idOf(u));
    for (const k of ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD']) if (m?.[k] !== undefined) env[k] = m[k];
  }
  const bin = await ensureNodeVersion(sys, u.node);
  return { ...env, PATH: `${path.join(bin)}:/usr/local/bin:/usr/bin:/bin`, HOME: sys.paths.appsHome, NODE_ENV: 'production' };
}

/**
 * Ejecuta un comando del registro (`migrations.command`, `data.sanitize`, `data.seed`) en la
 * release, como apps. El texto viene del registro, que escribe el administrador: se pasa a
 * `bash -c` como un argumento, sin interpolar nada más.
 */
export async function runAppCommand(sys: Sys, u: ResolvedEnv, releaseDir: string, command: string, opts: { migrationUser: boolean; timeoutMs: number; what: string }): Promise<string> {
  const env = await commandEnv(sys, u, opts.migrationUser);
  sys.log.step(`${opts.what}: ${command}`);
  const r = await mutate(sys, 'bash', ['-c', command], { ...(sys.isRoot ? { user: APPS_USER } : {}), cwd: releaseDir, env, timeoutMs: opts.timeoutMs });
  const out = `${r.stdout}\n${r.stderr}`.trim();
  if (r.exitCode !== 0) throw new HangarError(`${opts.what} falló (código ${r.exitCode}):\n${out.split('\n').slice(-20).join('\n')}`);
  return out;
}

// ---------------------------------------------------------------------------
// Ejecutor SQL incluido
// ---------------------------------------------------------------------------

export interface SqlMigration {
  name: string;
  checksum: string;
  sql: string;
}

export async function sqlMigrations(releaseDir: string, dir: string): Promise<SqlMigration[]> {
  const rel = dir.replace(/^\/+/, '');
  if (rel.split('/').includes('..')) throw new HangarError(`migrations.dir inválido: ${dir}`);
  const full = path.join(releaseDir, ...rel.split('/'));
  const out: SqlMigration[] = [];
  for (const name of (await listDir(full)).filter((n) => n.endsWith('.sql')).sort()) {
    if (!SQL_FILE.test(name)) throw new HangarError(`nombre de migración inválido: ${name}`);
    const sql = (await readText(path.join(full, name))) ?? '';
    out.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  return out;
}

export interface MigrationStatus {
  tool: ResolvedEnv['migrations']['tool'];
  applied: { name: string; applied_at?: string }[];
  pending: string[];
  /** Salida de status_command (tool: command) cuando no trae las listas en el formato de Hangar. */
  output?: string;
  /** No se sabe qué está pendiente (tool: command sin listas). */
  unknown?: boolean;
}

const STATUS_HEAD = /^(pendientes|pending|aplicadas|applied)\s*:\s*(\d+)$/i;
const STATUS_ITEM = /^[-*]\s+(\S+)(?:\s+\(([^()]*)\))?$/;
const STATUS_DATE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/;

/**
 * Lee la salida de status_command si sigue el formato de Hangar (D-126): "Pendientes: N" y
 * "Aplicadas: N", cada una seguida de N líneas "- nombre (fecha)". Si las cuentas no cuadran o
 * falta una sección devuelve undefined, y la salida se muestra tal cual.
 */
export function parseStatusOutput(text: string): Pick<MigrationStatus, 'applied' | 'pending'> | undefined {
  const lists: Partial<Record<'pending' | 'applied', { count: number; items: { name: string; applied_at?: string }[] }>> = {};
  let current: { count: number; items: { name: string; applied_at?: string }[] } | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const head = STATUS_HEAD.exec(line);
    if (head) {
      const key = /^p/i.test(head[1]!) ? 'pending' : 'applied';
      if (lists[key]) return undefined;
      current = lists[key] = { count: Number(head[2]), items: [] };
      continue;
    }
    const item = STATUS_ITEM.exec(line);
    if (!item || !current) continue;
    const date = item[2] && STATUS_DATE.test(item[2]) && !Number.isNaN(Date.parse(item[2])) ? item[2] : undefined;
    current.items.push({ name: item[1]!, ...(date ? { applied_at: date } : {}) });
  }
  const { pending, applied } = lists;
  if (!pending || !applied || pending.items.length !== pending.count || applied.items.length !== applied.count) return undefined;
  const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { pending: pending.items.map((p) => p.name).sort(), applied: applied.items.sort(byName) };
}

/** Sin las líneas "> paquete@versión script" que npm agrega al principio. */
const withoutNpmBanner = (text: string) => text.replace(/^(?:\s*> .*(?:\n|$))+/, '').trim();

async function appliedSql(sys: Sys, creds: Credentials & { database: string }): Promise<Map<string, { checksum: string; applied_at: string }>> {
  const rows = await sqlAs(sys, creds, creds.database, `${MIGRATIONS_TABLE_SQL}\nSELECT name, checksum, applied_at FROM _hangar_migrations ORDER BY name;`);
  return new Map(rows.map((r) => [r[0]!, { checksum: r[1]!, applied_at: r[2]! }]));
}

/** Estado de las migraciones de una release en un entorno. */
export async function migrationStatus(sys: Sys, u: ResolvedEnv, releaseDir: string): Promise<MigrationStatus> {
  const tool = u.migrations.tool;
  if (tool === 'none' || !u.database) return { tool, applied: [], pending: [] };
  if (tool === 'command') {
    if (!u.migrations.status_command) return { tool, applied: [], pending: [], unknown: true };
    const out = await runAppCommand(sys, u, releaseDir, u.migrations.status_command, { migrationUser: true, timeoutMs: 120_000, what: 'Estado de migraciones' });
    const parsed = parseStatusOutput(out);
    return parsed ? { tool, ...parsed } : { tool, applied: [], pending: [], unknown: true, output: withoutNpmBanner(out) };
  }
  const creds = await migrationCredentials(sys, u);
  const files = await sqlMigrations(releaseDir, u.migrations.dir);
  const applied = await appliedSql(sys, creds);
  for (const f of files) {
    const a = applied.get(f.name);
    if (a && a.checksum !== f.checksum) {
      throw new RevertedError(`la migración ${f.name} ya se aplicó en ${u.ref} y su contenido cambió. Crea una migración nueva en vez de editar una aplicada.`, GateExit.MIGRATION_FAILED);
    }
  }
  return {
    tool,
    applied: [...applied.entries()].map(([name, a]) => ({ name, applied_at: a.applied_at })),
    pending: files.filter((f) => !applied.has(f.name)).map((f) => f.name),
  };
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

/** Dump de la base del entorno en snapshots/<nombre>, y deja solo los últimos 5 de ese tipo. */
export async function takeSnapshot(sys: Sys, u: ResolvedEnv, name: string): Promise<string> {
  if (!u.database) throw new HangarError(`${u.ref} no tiene base de datos`);
  const dir = sys.paths.snapshotsDir(idOf(u));
  await ensureDir(sys, dir, sys.isRoot ? { mode: 0o700, owner: APPS_USER, group: APPS_USER } : {});
  const file = path.join(dir, name);
  sys.log.step(`Snapshot de ${u.database} → ${name}`);
  // Como root se usa el socket; como apps, el usuario de migraciones.
  const creds = sys.isRoot ? undefined : await migrationCredentials(sys, u);
  await dumpDatabase(sys, u.database, file, creds);
  await pruneSnapshots(sys, u, name.split('-')[0]!);
  return file;
}

export async function pruneSnapshots(sys: Sys, u: ResolvedEnv, prefix: string, keep = SNAPSHOTS_KEEP): Promise<string[]> {
  const dir = sys.paths.snapshotsDir(idOf(u));
  const all = (await listDir(dir)).filter((n) => n.startsWith(`${prefix}-`) && n.endsWith('.sql.gz')).sort().reverse();
  const removed = all.slice(keep);
  for (const n of removed) await remove(sys, path.join(dir, n));
  return removed;
}

// ---------------------------------------------------------------------------
// Aplicar
// ---------------------------------------------------------------------------

export interface MigrateResult {
  ran: string[];
  snapshot?: string;
  skipped?: string;
}

function restoreHint(u: ResolvedEnv, snapshot: string | undefined): string {
  return snapshot ? `\nSi quedó a medias, puedes volver al snapshot: hangar db restore ${u.ref} --snapshot ${path.basename(snapshot)}` : '';
}

/**
 * Aplica las migraciones pendientes de una release (con snapshot previo). Lanza RevertedError
 * con código 6 en ci-gate si fallan; la versión activa no se toca.
 */
export async function runMigrations(sys: Sys, u: ResolvedEnv, releaseDir: string, release: string): Promise<MigrateResult> {
  const tool = u.migrations.tool;
  if (tool === 'none' || !u.database) return { ran: [], skipped: 'sin migraciones' };
  let snapshot: string | undefined;
  if (tool === 'sql') {
    const status = await migrationStatus(sys, u, releaseDir);
    if (status.pending.length === 0) return { ran: [] };
    snapshot = await takeSnapshot(sys, u, snapshotName(release));
    const creds = await migrationCredentials(sys, u);
    const files = (await sqlMigrations(releaseDir, u.migrations.dir)).filter((f) => status.pending.includes(f.name));
    const ran: string[] = [];
    for (const f of files) {
      sys.log.step(`Migración ${f.name}`);
      if (sys.dryRun) {
        ran.push(f.name);
        continue;
      }
      try {
        await sqlAs(sys, creds, creds.database, f.sql, { timeoutMs: durationMs(u.migrations.timeout) });
        await sqlAs(sys, creds, creds.database, `INSERT INTO _hangar_migrations (name, checksum, applied_at) VALUES ('${f.name}', '${f.checksum}', UTC_TIMESTAMP());`);
      } catch (err) {
        const done = ran.length ? ` Ya aplicadas en este deploy: ${ran.join(', ')}.` : '';
        throw new RevertedError(`la migración ${f.name} falló en ${u.ref}: ${(err as Error).message}.${done} La versión activa sigue funcionando.${restoreHint(u, snapshot)}`, GateExit.MIGRATION_FAILED);
      }
      ran.push(f.name);
    }
    return { ran, snapshot };
  }
  // tool: command — no se sabe qué está pendiente: siempre snapshot y comando.
  snapshot = await takeSnapshot(sys, u, snapshotName(release));
  try {
    await runAppCommand(sys, u, releaseDir, u.migrations.command!, { migrationUser: true, timeoutMs: durationMs(u.migrations.timeout), what: 'Migraciones' });
  } catch (err) {
    throw new RevertedError(`${(err as Error).message}\nLa versión activa sigue funcionando.${restoreHint(u, snapshot)}`, GateExit.MIGRATION_FAILED);
  }
  return { ran: [u.migrations.command!], snapshot };
}

/**
 * Hook del deploy (beforeActivate): con `auto: true` migra; con `auto: false` y migraciones
 * pendientes (o que no se pueden saber), el deploy espera a `hangar migrate`.
 */
export function migrationHook(sys: Sys): (u: ResolvedEnv, releaseDir: string) => Promise<void> {
  return async (u, releaseDir) => {
    if (u.type !== 'api' || u.migrations.tool === 'none' || !u.database) return;
    const release = path.basename(releaseDir);
    if (!u.migrations.auto) {
      const status = await migrationStatus(sys, u, releaseDir);
      // Con tool: command siempre espera: lo que informa la app es para mostrar, no decide un deploy (D-126).
      const unsure = status.unknown || (u.migrations.tool === 'command' && status.pending.length === 0);
      if (unsure || status.pending.length > 0) {
        const what = unsure ? 'puede tener migraciones' : `tiene migraciones pendientes (${status.pending.join(', ')})`;
        throw new RevertedError(
          `${u.ref} ${what} y usa auto: false. La release ${release} quedó subida sin activar: revisa con hangar migrate ${u.ref} --status y aplica con hangar migrate ${u.ref}.`,
          GateExit.MIGRATION_FAILED,
        );
      }
      return;
    }
    const r = await runMigrations(sys, u, releaseDir, release);
    if (r.ran.length > 0) sys.log.info(`  migraciones aplicadas: ${r.ran.join(', ')}`);
  };
}

