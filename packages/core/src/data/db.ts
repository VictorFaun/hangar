/**
 * `hangar migrate` y `hangar db backup|restore|clone|reset` (plan 1.11).
 * Nunca se copian datos hacia un entorno protegido sin doble confirmación, y desde un entorno
 * protegido solo con anonimización (o `--no-sanitize` explícito).
 */
import path from 'node:path';
import { audited } from '../audit';
import { FILES_SUFFIX } from '../backups';
import { findUnits, getApp, type ConfigModel } from '../config/load';
import type { ResolvedEnv } from '../config/types';
import { ForbiddenError, HangarError, InvalidInputError, NotFoundError } from '../errors';
import { exists, isDir, listDir, remove } from '../fsx';
import { withEnvLock } from '../lock';
import { RE, type Ref } from '../naming';
import { databaseExists, dumpDatabase, emptyDatabase, restoreDatabase } from '../mysql';
import { activateRelease, currentRelease } from '../deploy/release';
import { readState } from '../state';
import type { Sys } from '../sys';
import { idOf } from '../vars';
import { durationMs, migrationStatus, runAppCommand, runMigrations, takeSnapshot, type MigrateResult, type MigrationStatus } from './migrations';

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
}

function dbUnit(model: ConfigModel, ref: Ref & { env: string }): ResolvedEnv {
  const units = findUnits(model, ref).filter((u) => u.database);
  if (units.length === 0) throw new InvalidInputError(`${ref.app}@${ref.env} no tiene base de datos`);
  if (units.length > 1) throw new InvalidInputError(`${ref.app} tiene varias bases: indica el componente (<proyecto>/<componente>@${ref.env})`);
  return units[0]!;
}

// ---------------------------------------------------------------------------
// migrate
// ---------------------------------------------------------------------------

/** Release sobre la que trabaja `migrate`: la indicada, o la más nueva subida (aunque no esté activa). */
async function targetRelease(sys: Sys, u: ResolvedEnv, release?: string): Promise<string> {
  if (release) {
    if (!(await isDir(sys.paths.releaseDir(idOf(u), release)))) throw new NotFoundError(`no existe la release ${release} en ${u.ref}`);
    return release;
  }
  const all = (await listDir(sys.paths.releasesDir(idOf(u)))).filter((r) => RE.release.test(r)).sort();
  const newest = all[all.length - 1];
  if (!newest) throw new NotFoundError(`${u.ref} no tiene releases`);
  return newest;
}

export async function migrateStatus(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, release?: string): Promise<MigrationStatus & { release: string; active: boolean }> {
  const u = dbUnit(model, ref);
  const r = await targetRelease(sys, u, release);
  const status = await migrationStatus(sys, u, sys.paths.releaseDir(idOf(u), r));
  return { ...status, release: r, active: r === (await currentRelease(sys, u)) };
}

/**
 * `hangar migrate <ref>@<env>`: aplica las migraciones pendientes de la release más nueva
 * (con snapshot previo) y, si esa release no estaba activa (deploy en espera por `auto: false`),
 * la activa.
 */
export async function migrate(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, release?: string): Promise<MigrateResult & { release: string; activated: boolean }> {
  const u = dbUnit(model, ref);
  const r = await targetRelease(sys, u, release);
  return audited(sys, 'migrate', { ref: u.ref, release: r }, () =>
    withEnvLock(sys, u.vhost, async () => {
      const result = await runMigrations(sys, u, sys.paths.releaseDir(idOf(u), r), r);
      let activated = false;
      if (r !== (await currentRelease(sys, u))) {
        const state = await readState(sys);
        const meta = state.units[u.vhost]?.releases?.[r] ?? { commit: r.slice(-7), created_at: sys.now().toISOString() };
        await activateRelease(sys, u, r, { meta });
        activated = true;
      }
      return { ...result, release: r, activated };
    }),
  );
}

// ---------------------------------------------------------------------------
// backup / restore
// ---------------------------------------------------------------------------

export async function dbBackup(sys: Sys, model: ConfigModel, ref: Ref & { env: string }): Promise<{ ref: string; file: string }> {
  const u = dbUnit(model, ref);
  return audited(sys, 'db backup', { ref: u.ref }, async () => ({ ref: u.ref, file: await takeSnapshot(sys, u, `manual-${stamp(sys.now())}.sql.gz`) }));
}

/** Busca un respaldo por nombre en snapshots/, daily/ y weekly/ del entorno. */
export async function findBackup(sys: Sys, u: ResolvedEnv, name: string): Promise<string> {
  if (!/^[A-Za-z0-9._-]+\.sql\.gz$/.test(name)) throw new InvalidInputError(`nombre de respaldo inválido: ${name}`);
  const id = idOf(u);
  for (const dir of [sys.paths.snapshotsDir(id), sys.paths.backupDailyDir(id), sys.paths.backupWeeklyDir(id), sys.paths.backupEnvDir(id)]) {
    const f = path.join(dir, name);
    if (await exists(f)) return f;
  }
  throw new NotFoundError(`no existe el respaldo ${name} de ${u.ref}`);
}

export interface BackupRow {
  name: string;
  kind: string;
}

export async function listBackups(sys: Sys, u: ResolvedEnv): Promise<BackupRow[]> {
  const id = idOf(u);
  const out: BackupRow[] = [];
  for (const [kind, dir] of [
    ['snapshot', sys.paths.snapshotsDir(id)],
    ['diario', sys.paths.backupDailyDir(id)],
    ['semanal', sys.paths.backupWeeklyDir(id)],
  ] as const) {
    for (const n of await listDir(dir)) if (n.endsWith('.sql.gz')) out.push({ name: n, kind });
  }
  return out;
}

export interface ConfirmData {
  yes?: boolean;
  /** Nombre de la app: exigido para escribir en un entorno protegido. */
  confirm?: string;
}

function assertCanOverwrite(u: ResolvedEnv, opts: ConfirmData, what: string): void {
  if (u.protected) {
    if (!opts.yes || opts.confirm !== u.app) throw new ForbiddenError(`${what} reemplaza los datos de ${u.ref}, que es protegido: confirma con --yes --confirm ${u.app}`);
  } else if (!opts.yes && opts.confirm !== u.app) {
    throw new ForbiddenError(`${what} reemplaza los datos de ${u.ref}: responde la pregunta o usa --yes`);
  }
}

/** Aviso para restaurar o copiar la base de una API con carpetas compartidas (D-117): los archivos no la acompañan. */
export function filesNote(u: ResolvedEnv, action: 'restore' | 'clone'): string | undefined {
  if (u.shared_dirs.length === 0) return undefined;
  const dirs = u.shared_dirs.join(', ');
  return action === 'restore'
    ? `Los archivos de ${dirs} no vuelven atrás con la base. Si hace falta, están en los respaldos diarios (daily/<fecha>${FILES_SUFFIX}).`
    : `Los archivos de ${dirs} no se copian (pueden ser datos personales): en ${u.ref} los registros pueden apuntar a archivos que no existen.`;
}

/** `hangar db restore <ref>@<env> --snapshot <nombre>`: toma un snapshot de seguridad y restaura. */
export async function dbRestore(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, name: string, opts: ConfirmData): Promise<{ ref: string; restored: string; safety: string; files_note?: string }> {
  const u = dbUnit(model, ref);
  const file = await findBackup(sys, u, name);
  assertCanOverwrite(u, opts, 'Restaurar');
  return audited(sys, 'db restore', { ref: u.ref, snapshot: name }, () =>
    withEnvLock(sys, u.vhost, async () => {
      const safety = await takeSnapshot(sys, u, `pre-restore-${stamp(sys.now())}.sql.gz`);
      await emptyDatabase(sys, u.database!);
      await restoreDatabase(sys, u.database!, file);
      const note = filesNote(u, 'restore');
      if (note) sys.log.warn(note);
      return { ref: u.ref, restored: name, safety, ...(note ? { files_note: note } : {}) };
    }),
  );
}

// ---------------------------------------------------------------------------
// clone
// ---------------------------------------------------------------------------

export interface CloneOptions extends ConfirmData {
  noSanitize?: boolean;
}

/**
 * `hangar db clone <app> --from <a> --to <b>`: copia los datos y corre `data.sanitize`. Desde un
 * entorno protegido sin script de anonimización se detiene, salvo `--no-sanitize`. Si la
 * anonimización falla, la base destino se vacía para no dejar datos personales.
 */
export async function dbClone(sys: Sys, model: ConfigModel, ref: Ref, from: string, to: string, opts: CloneOptions): Promise<{ from: string; to: string; sanitized: boolean; files_note?: string }[]> {
  if (from === to) throw new InvalidInputError('el origen y el destino son el mismo entorno');
  const app = getApp(model, ref.app);
  const targets = findUnits(model, { ...ref, env: to }).filter((u) => u.database);
  if (targets.length === 0) throw new InvalidInputError(`${ref.app}@${to} no tiene base de datos`);
  const pairs = targets.map((t) => {
    const s = app.units.find((x) => x.env === from && x.component === t.component && x.database);
    if (!s) throw new NotFoundError(`${ref.app}@${from} no tiene la base de ${t.ref}`);
    return { s, t };
  });
  for (const { s, t } of pairs) {
    if (s.protected && !t.data.sanitize && !opts.noSanitize) {
      throw new ForbiddenError(`${s.ref} es protegido y ${t.app} no tiene data.sanitize para anonimizar: agrégalo, o usa --no-sanitize si los datos no son personales`);
    }
    assertCanOverwrite(t, opts, 'Clonar');
  }
  return audited(sys, 'db clone', { app: ref.app, from, to, no_sanitize: opts.noSanitize }, async () => {
    const out: { from: string; to: string; sanitized: boolean; files_note?: string }[] = [];
    for (const { s, t } of pairs) {
      await withEnvLock(sys, t.vhost, async () => {
        if (!(await databaseExists(sys, s.database!))) throw new NotFoundError(`no existe la base ${s.database}`);
        const tmp = path.join(sys.paths.tmpDir, `clone-${s.vhost}-${stamp(sys.now())}.sql.gz`);
        try {
          await dumpDatabase(sys, s.database!, tmp);
          if (await databaseExists(sys, t.database!)) await takeSnapshot(sys, t, `pre-clone-${stamp(sys.now())}.sql.gz`);
          await emptyDatabase(sys, t.database!);
          await restoreDatabase(sys, t.database!, tmp);
        } finally {
          await remove(sys, tmp);
        }
        let sanitized = false;
        if (t.data.sanitize && !opts.noSanitize) {
          // El código del destino; si aún no tiene deploy (env add --copy-data), el del origen.
          const tCur = await currentRelease(sys, t);
          const sCur = await currentRelease(sys, s);
          const dir = tCur ? sys.paths.releaseDir(idOf(t), tCur) : sCur ? sys.paths.releaseDir(idOf(s), sCur) : undefined;
          try {
            if (!dir) throw new HangarError(`${t.ref} no tiene una release activa donde correr data.sanitize`);
            await runAppCommand(sys, t, dir, t.data.sanitize, { migrationUser: true, timeoutMs: durationMs(t.migrations.timeout) * 4, what: 'Anonimización' });
            sanitized = true;
          } catch (err) {
            await emptyDatabase(sys, t.database!);
            throw new HangarError(`${(err as Error).message}\nLa base ${t.database} se vació para no dejar datos sin anonimizar.`);
          }
        }
        const note = filesNote(t, 'clone');
        if (note) sys.log.warn(note);
        out.push({ from: s.ref, to: t.ref, sanitized, ...(note ? { files_note: note } : {}) });
      });
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// reset
// ---------------------------------------------------------------------------

/** Vacía la base, aplica las migraciones de la release activa y corre `data.seed`. */
async function resetUnit(sys: Sys, u: ResolvedEnv): Promise<{ ref: string; migrations: string[]; seeded: boolean }> {
  return withEnvLock(sys, u.vhost, async () => {
    const current = await currentRelease(sys, u);
    if (!current) throw new HangarError(`${u.ref} no tiene una release activa: despliega antes de resetear`);
    const dir = sys.paths.releaseDir(idOf(u), current);
    await emptyDatabase(sys, u.database!);
    const m = await runMigrations(sys, { ...u, migrations: { ...u.migrations, auto: true } }, dir, current);
    let seeded = false;
    if (u.data.seed) {
      await runAppCommand(sys, u, dir, u.data.seed, { migrationUser: true, timeoutMs: durationMs(u.migrations.timeout) * 4, what: 'Datos de ejemplo' });
      seeded = true;
    }
    return { ref: u.ref, migrations: m.ran, seeded };
  });
}

export async function dbReset(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, opts: ConfirmData) {
  const u = dbUnit(model, ref);
  assertCanOverwrite(u, opts, 'Resetear');
  return audited(sys, 'db reset', { ref: u.ref }, () => resetUnit(sys, u));
}

/** `hangar db reset --scheduled` (cron): entornos con `reset: daily`, y `weekly` los domingos. */
export async function scheduledResets(sys: Sys, model: ConfigModel): Promise<{ ref: string; ok: boolean; message?: string }[]> {
  const sunday = sys.now().getDay() === 0;
  const out: { ref: string; ok: boolean; message?: string }[] = [];
  for (const app of model.apps.values()) {
    for (const u of app.units) {
      if (!u.database || !u.reset || u.protected) continue;
      if (u.reset === 'weekly' && !sunday) continue;
      try {
        await audited(sys, 'db reset', { ref: u.ref, scheduled: true }, () => resetUnit(sys, u));
        out.push({ ref: u.ref, ok: true });
      } catch (err) {
        out.push({ ref: u.ref, ok: false, message: (err as Error).message });
      }
    }
  }
  return out;
}

