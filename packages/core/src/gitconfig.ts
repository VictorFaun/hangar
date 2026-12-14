/** /etc/hangar como repo git: commit automático en cada cambio y push diario a infra-<servidor>. */
import path from 'node:path';
import { exists } from './fsx';
import { mutate, query, type Sys } from './sys';

/** Hace commit de todo lo que cambió en /etc/hangar. Devuelve true si hubo commit. */
export async function commitEtc(sys: Sys, message: string): Promise<boolean> {
  if (sys.dryRun) return false;
  if (!(await exists(path.join(sys.paths.etc, '.git')))) return false;
  const status = await query(sys, 'git', ['-C', sys.paths.etc, 'status', '--porcelain']);
  if (status.exitCode !== 0 || status.stdout.trim() === '') return false;
  await mutate(sys, 'git', ['-C', sys.paths.etc, 'add', '-A']);
  const r = await mutate(sys, 'git', ['-C', sys.paths.etc, '-c', 'user.name=hangar', '-c', `user.email=hangar@localhost`, 'commit', '-q', '-m', `${message} [${sys.origin}:${sys.actor}]`]);
  return r.exitCode === 0;
}

/** Último commit (para revertir en self-update). */
export async function etcHead(sys: Sys): Promise<string | undefined> {
  const r = await query(sys, 'git', ['-C', sys.paths.etc, 'rev-parse', 'HEAD']);
  return r.exitCode === 0 ? r.stdout.trim() : undefined;
}

/**
 * Deja /etc/hangar como estaba en `commit` (archivos agregados después se quitan) y lo
 * registra como un commit nuevo: el historial no se pierde.
 */
export async function restoreEtc(sys: Sys, commit: string, message: string): Promise<boolean> {
  if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error(`commit inválido: ${commit}`);
  if (sys.dryRun) return false;
  const r = await mutate(sys, 'git', ['-C', sys.paths.etc, 'read-tree', '-u', '--reset', commit]);
  if (r.exitCode !== 0) throw new Error(`no se pudo restaurar /etc/hangar a ${commit}: ${r.stderr.trim()}`);
  return commitEtc(sys, message);
}

/** Commits de /etc/hangar posteriores a `commit` (para avisar qué se deshace). */
export async function etcCommitsSince(sys: Sys, commit: string): Promise<string[]> {
  const r = await query(sys, 'git', ['-C', sys.paths.etc, 'log', '--format=%h %s', `${commit}..HEAD`]);
  return r.exitCode === 0 ? r.stdout.split('\n').filter(Boolean) : [];
}
