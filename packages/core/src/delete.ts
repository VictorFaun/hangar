/**
 * Borrar a mano un respaldo o una release guardada (D-124). Los dos comandos son destructivos:
 * piden confirmación, y en entornos protegidos el nombre de la app (especificación 11).
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { audited } from './audit';
import { forgetBackup } from './backups';
import { findUnit, type ConfigModel } from './config/load';
import { currentRelease, forgetReleases } from './deploy/release';
import { ForbiddenError, InvalidInputError, NotFoundError } from './errors';
import { isDir, listDir, remove } from './fsx';
import type { BackupFile } from './insights';
import { withEnvLock } from './lock';
import { assertRelease, type EnvId, type Ref } from './naming';
import { assertConfirmed, type ConfirmOptions } from './provision/lifecycle';
import type { Sys } from './sys';
import { idOf } from './vars';

export type BackupKind = BackupFile['kind'];
export const BACKUP_KINDS: readonly BackupKind[] = ['daily', 'weekly', 'snapshot', 'env'];

/** Nombre de cualquier respaldo de la lista: sin carpetas y sin empezar con punto ni guion. */
const BACKUP_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export function assertBackupFile(kind: string, file: string): asserts kind is BackupKind {
  if (!(BACKUP_KINDS as readonly string[]).includes(kind)) throw new InvalidInputError(`tipo de respaldo inválido: "${kind}" (usa ${BACKUP_KINDS.join(', ')})`);
  if (!BACKUP_FILE.test(file)) throw new InvalidInputError(`nombre de respaldo inválido: "${file}"`);
}

function backupDir(sys: Sys, id: EnvId, kind: BackupKind): string {
  if (kind === 'daily') return sys.paths.backupDailyDir(id);
  if (kind === 'weekly') return sys.paths.backupWeeklyDir(id);
  return kind === 'env' ? sys.paths.envBackupsDir(id) : sys.paths.snapshotsDir(id);
}

export interface BackupDeleted {
  ref: string;
  kind: BackupKind;
  file: string;
}

/**
 * `hangar backup delete <ref> <tipo> <archivo>`: borra un respaldo local. La copia externa de los
 * diarios, semanales y `.env` es un espejo, así que lo pierde en el siguiente `backup run`.
 */
export async function backupDelete(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, kind: string, file: string, opts: ConfirmOptions): Promise<BackupDeleted> {
  assertBackupFile(kind, file);
  const u = findUnit(model, ref);
  const full = path.join(backupDir(sys, idOf(u), kind), file);
  const present = async () => (await fs.lstat(full).catch(() => undefined))?.isFile() ?? false;
  if (!(await present())) throw new NotFoundError(`no existe el respaldo ${file} (${kind}) de ${u.ref}`);
  if (!sys.dryRun) assertConfirmed(u.app, [u], opts, `Eliminar el respaldo ${file} de ${u.ref}`);
  return audited(sys, 'backup delete', { ref: u.ref, kind, file }, () =>
    // Con el candado: nunca en medio de una restauración o de una migración del mismo entorno.
    withEnvLock(sys, u.vhost, async () => {
      if (!(await present())) throw new NotFoundError(`no existe el respaldo ${file} (${kind}) de ${u.ref}`);
      await remove(sys, full, { detail: 'a mano' });
      if (kind === 'daily') await forgetBackup(sys, u, full);
      return { ref: u.ref, kind, file };
    }),
  );
}

/** `hangar release delete <ref> <release>`: borra una release guardada. Nunca la activa. */
export async function releaseDelete(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, release: string, opts: ConfirmOptions): Promise<{ ref: string; release: string; remaining: number }> {
  assertRelease(release);
  const u = findUnit(model, ref);
  const dir = sys.paths.releaseDir(idOf(u), release);
  const check = async () => {
    if (!(await isDir(dir))) throw new NotFoundError(`no existe la release ${release} en ${u.ref}`);
    if ((await currentRelease(sys, u)) === release) throw new ForbiddenError(`${release} es la release activa de ${u.ref}: no se puede eliminar`);
  };
  await check();
  if (!sys.dryRun) assertConfirmed(u.app, [u], opts, `Eliminar la release ${release} de ${u.ref}`);
  return audited(sys, 'release delete', { ref: u.ref, release }, () =>
    withEnvLock(sys, u.vhost, async () => {
      // Mientras se esperaba el candado, un rollback pudo activarla.
      await check();
      await remove(sys, dir, { recursive: true, detail: 'a mano' });
      await forgetReleases(sys, u, [release]);
      const left = (await listDir(sys.paths.releasesDir(idOf(u)))).filter((r) => /^\d{8}-/.test(r) && r !== release);
      return { ref: u.ref, release, remaining: left.length };
    }),
  );
}
