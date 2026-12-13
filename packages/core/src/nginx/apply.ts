/**
 * Cambios de configuración de Nginx como una transacción: se escriben los archivos,
 * se prueba con `nginx -t` y, si falla, se restaura todo lo anterior. Solo entonces se recarga.
 */
import * as fs from 'node:fs/promises';
import { HangarError, ExitCode } from '../errors';
import { exists, readLink, readText, remove, symlinkAtomic, writeFile } from '../fsx';
import { mutate, query, type Sys } from '../sys';

export interface NginxFileChange {
  kind: 'file';
  file: string;
  /** null = borrar el archivo. */
  content: string | null;
  mode?: number;
}

export interface NginxLinkChange {
  kind: 'link';
  link: string;
  /** null = quitar el enlace. */
  target: string | null;
}

export type NginxChange = NginxFileChange | NginxLinkChange;

interface Backup {
  change: NginxChange;
  before: string | undefined;
}

export class NginxTestError extends HangarError {
  readonly output: string;
  constructor(output: string) {
    super(`nginx -t falló; se restauró la configuración anterior:\n${output.trim()}`, ExitCode.FAILED_REVERTED);
    this.output = output;
  }
}

/** Prueba la configuración completa de Nginx. */
export async function nginxTest(sys: Sys): Promise<{ ok: boolean; output: string }> {
  const r = await query(sys, 'nginx', ['-t', '-q']);
  return { ok: r.exitCode === 0, output: `${r.stderr}\n${r.stdout}`.trim() };
}

export async function nginxReload(sys: Sys): Promise<void> {
  const r = await mutate(sys, 'systemctl', ['reload', 'nginx']);
  if (r.exitCode !== 0) {
    const r2 = await mutate(sys, 'nginx', ['-s', 'reload']);
    if (r2.exitCode !== 0) throw new HangarError(`no se pudo recargar Nginx: ${r2.stderr || r.stderr}`);
  }
}

/**
 * Aplica cambios de Nginx. Devuelve true si algo cambió (y se recargó).
 * Con `reload: false` no recarga (lo hace quien llama, por ejemplo después de varios cambios).
 */
export async function applyNginxChanges(sys: Sys, changes: NginxChange[], opts: { reload?: boolean; test?: boolean } = {}): Promise<boolean> {
  const backups: Backup[] = [];
  let changed = false;
  for (const c of changes) {
    if (c.kind === 'file') {
      const before = await readText(c.file);
      if (c.content === null) {
        if (before === undefined) continue;
        backups.push({ change: c, before });
        changed = (await remove(sys, c.file)) || changed;
      } else {
        if (before === c.content) continue;
        backups.push({ change: c, before });
        changed = (await writeFile(sys, c.file, c.content, { mode: c.mode ?? 0o644 })) || changed;
      }
    } else {
      const before = await readLink(c.link);
      if (c.target === null) {
        if (before === undefined && !(await exists(c.link))) continue;
        backups.push({ change: c, before });
        changed = (await remove(sys, c.link)) || changed;
      } else {
        if (before === c.target) continue;
        backups.push({ change: c, before });
        changed = (await symlinkAtomic(sys, c.target, c.link)) || changed;
      }
    }
  }
  if (!changed || sys.dryRun) return changed;

  if (opts.test !== false) {
    const t = await nginxTest(sys);
    if (!t.ok) {
      await restore(sys, backups);
      throw new NginxTestError(t.output);
    }
  }
  if (opts.reload !== false) await nginxReload(sys);
  return true;
}

async function restore(sys: Sys, backups: Backup[]): Promise<void> {
  for (const b of [...backups].reverse()) {
    try {
      if (b.change.kind === 'file') {
        if (b.before === undefined) await fs.rm(b.change.file, { force: true });
        else await fs.writeFile(b.change.file, b.before);
      } else {
        await fs.rm(b.change.link, { force: true });
        if (b.before !== undefined) await fs.symlink(b.before, b.change.link);
      }
    } catch (err) {
      sys.log.warn(`no se pudo restaurar ${b.change.kind === 'file' ? b.change.file : b.change.link}: ${(err as Error).message}`);
    }
  }
}
