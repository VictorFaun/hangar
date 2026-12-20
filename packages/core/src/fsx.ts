/** Operaciones de archivos idempotentes, atómicas y con --dry-run. */
import { createTwoFilesPatch } from 'diff';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { record, type Sys } from './sys';

export interface Ownership {
  owner?: string;
  group?: string;
}

export interface WriteOptions extends Ownership {
  mode?: number;
  /** No mostrar el contenido en el diff (.env, llaves). */
  secret?: boolean;
}

export async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw err;
  }
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export async function readLink(p: string): Promise<string | undefined> {
  try {
    return await fs.readlink(p);
  } catch {
    return undefined;
  }
}

export function unifiedDiff(file: string, before: string | undefined, after: string): string {
  return createTwoFilesPatch(file, file, before ?? '', after, before === undefined ? '(no existe)' : 'actual', 'nuevo', { context: 3 });
}

// ---------------------------------------------------------------------------
// Usuarios y grupos (para chown)
// ---------------------------------------------------------------------------

const idCache = new Map<string, Map<string, number>>();

async function idMap(sys: Sys, kind: 'passwd' | 'group'): Promise<Map<string, number>> {
  const file = sys.paths.join('etc', kind);
  const cached = idCache.get(file);
  if (cached) return cached;
  const map = new Map<string, number>();
  for (const line of ((await readText(file)) ?? '').split('\n')) {
    const parts = line.split(':');
    if (parts.length >= 3 && parts[0]) map.set(parts[0], Number(parts[2]));
  }
  idCache.set(file, map);
  return map;
}

export function clearIdCache(): void {
  idCache.clear();
}

export async function lookupUid(sys: Sys, user: string): Promise<number | undefined> {
  return (await idMap(sys, 'passwd')).get(user);
}

export async function lookupGid(sys: Sys, group: string): Promise<number | undefined> {
  return (await idMap(sys, 'group')).get(group);
}

async function applyOwnership(sys: Sys, target: string, own: Ownership, isLink = false): Promise<void> {
  if (!sys.isRoot || (!own.owner && !own.group)) return;
  const uid = own.owner ? await lookupUid(sys, own.owner) : -1;
  const gid = own.group ? await lookupGid(sys, own.group) : own.owner ? await lookupGid(sys, own.owner) : -1;
  if (uid === undefined) throw new Error(`no existe el usuario del sistema "${own.owner}"`);
  if (gid === undefined) throw new Error(`no existe el grupo del sistema "${own.group ?? own.owner}"`);
  if (isLink) await fs.lchown(target, uid, gid);
  else await fs.chown(target, uid, gid);
}

async function ownershipDiffers(sys: Sys, target: string, own: Ownership): Promise<boolean> {
  if (!sys.isRoot || (!own.owner && !own.group)) return false;
  const st = await fs.lstat(target);
  if (own.owner) {
    const uid = await lookupUid(sys, own.owner);
    if (uid !== undefined && st.uid !== uid) return true;
  }
  const g = own.group ?? own.owner;
  if (g) {
    const gid = await lookupGid(sys, g);
    if (gid !== undefined && st.gid !== gid) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------

/**
 * Escribe un archivo solo si cambia (contenido, permisos o dueño), de forma atómica.
 * Devuelve true si hubo (o habría) cambios.
 */
export async function writeFile(sys: Sys, file: string, content: string | Buffer, opts: WriteOptions = {}): Promise<boolean> {
  const before = await readBuffer(file);
  const next = typeof content === 'string' ? Buffer.from(content) : content;
  const sameContent = before !== undefined && before.equals(next);
  let sameMode = true;
  if (before !== undefined && opts.mode !== undefined && process.platform !== 'win32') {
    sameMode = ((await fs.stat(file)).mode & 0o7777) === opts.mode;
  }
  const sameOwner = before === undefined ? false : !(await ownershipDiffers(sys, file, opts));
  if (sameContent && sameMode && sameOwner) return false;

  const textual = typeof content === 'string' && !opts.secret;
  record(sys, {
    action: 'write',
    target: file,
    ...(opts.secret ? { detail: 'contenido oculto' } : {}),
    ...(!sameContent && textual ? { diff: unifiedDiff(file, before?.toString('utf8'), content) } : {}),
    ...(sameContent ? { detail: 'permisos o dueño' } : {}),
  });
  if (sys.dryRun) return true;

  if (sameContent) {
    if (opts.mode !== undefined) await fs.chmod(file, opts.mode);
    await applyOwnership(sys, file, opts);
    return true;
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    await fs.writeFile(tmp, next, { mode: opts.mode ?? 0o644 });
    if (opts.mode !== undefined) await fs.chmod(tmp, opts.mode);
    await applyOwnership(sys, tmp, opts);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
  return true;
}

async function readBuffer(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw err;
  }
}

/** Crea una carpeta (y sus padres) y ajusta permisos y dueño si difieren. */
/**
 * /var/lib/hangar/tmp: la crea el instalador con 2770 root:hangar, porque ahí escriben root y
 * hangar-apps (ci-gate). Si falta, se crea igual; si ya existe, nunca se le cambian permisos: un
 * comando de root que la dejara en 700 cortaría los deploys siguientes.
 */
export async function ensureTmpDir(sys: Sys): Promise<string> {
  if (!(await isDir(sys.paths.tmpDir)) && !sys.dryRun) {
    await fs.mkdir(sys.paths.tmpDir, { recursive: true, mode: 0o2770 });
    if (process.platform !== 'win32') await fs.chmod(sys.paths.tmpDir, 0o2770);
  }
  return sys.paths.tmpDir;
}

export async function ensureDir(sys: Sys, dir: string, opts: WriteOptions = {}): Promise<boolean> {
  const present = await isDir(dir);
  if (!present) {
    record(sys, { action: 'mkdir', target: dir, ...(opts.mode !== undefined ? { detail: `modo ${opts.mode.toString(8)}` } : {}) });
    if (sys.dryRun) return true;
    await fs.mkdir(dir, { recursive: true, mode: opts.mode ?? 0o755 });
    if (opts.mode !== undefined) await fs.chmod(dir, opts.mode);
    await applyOwnership(sys, dir, opts);
    return true;
  }
  let changed = false;
  if (opts.mode !== undefined && process.platform !== 'win32') {
    const mode = (await fs.stat(dir)).mode & 0o7777;
    if (mode !== opts.mode) {
      record(sys, { action: 'chmod', target: dir, detail: `${mode.toString(8)} → ${opts.mode.toString(8)}` });
      if (!sys.dryRun) await fs.chmod(dir, opts.mode);
      changed = true;
    }
  }
  if (await ownershipDiffers(sys, dir, opts)) {
    record(sys, { action: 'chmod', target: dir, detail: `dueño ${opts.owner ?? ''}:${opts.group ?? opts.owner ?? ''}` });
    if (!sys.dryRun) await applyOwnership(sys, dir, opts);
    changed = true;
  }
  return changed;
}

/** Crea o reemplaza un symlink de forma atómica (symlink temporal + rename). */
export async function symlinkAtomic(sys: Sys, target: string, link: string, own: Ownership = {}): Promise<boolean> {
  const current = await readLink(link);
  if (current === target) return false;
  record(sys, { action: 'symlink', target: link, detail: `→ ${target}${current ? ` (antes → ${current})` : ''}` });
  if (sys.dryRun) return true;
  const tmp = path.join(path.dirname(link), `.${path.basename(link)}.${randomBytes(4).toString('hex')}.tmp`);
  await fs.mkdir(path.dirname(link), { recursive: true });
  const linkTarget = process.platform === 'win32' && !path.isAbsolute(target) ? path.resolve(path.dirname(link), target) : target;
  // En Windows (solo pruebas) las carpetas usan junction, que no necesita privilegios.
  const type = process.platform === 'win32' ? ((await isDir(linkTarget)) ? 'junction' : 'file') : undefined;
  await fs.symlink(linkTarget, tmp, type);
  try {
    await applyOwnership(sys, tmp, own, true);
    if (process.platform === 'win32' && (await exists(link))) await fs.rm(link, { recursive: false, force: true });
    await fs.rename(tmp, link);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
  return true;
}

/** Borra un archivo o carpeta si existe. */
export async function remove(sys: Sys, target: string, opts: { recursive?: boolean; detail?: string } = {}): Promise<boolean> {
  if (!(await exists(target))) return false;
  record(sys, { action: 'remove', target, ...(opts.detail ? { detail: opts.detail } : {}) });
  if (sys.dryRun) return true;
  const st = await fs.lstat(target);
  if (st.isSymbolicLink() || !st.isDirectory()) await fs.rm(target, { force: true });
  else await fs.rm(target, { recursive: opts.recursive ?? false, force: true });
  return true;
}

/** Mueve un archivo o carpeta (mismo sistema de archivos). */
export async function move(sys: Sys, from: string, to: string): Promise<boolean> {
  if (!(await exists(from))) return false;
  if (await exists(to)) throw new Error(`no se puede mover ${from}: ${to} ya existe`);
  record(sys, { action: 'move', target: from, detail: `→ ${to}` });
  if (sys.dryRun) return true;
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.rename(from, to);
  return true;
}

export async function copyFile(sys: Sys, from: string, to: string, opts: WriteOptions = {}): Promise<boolean> {
  const content = await fs.readFile(from);
  return writeFile(sys, to, content, opts);
}

export async function isExecutable(file: string): Promise<boolean> {
  try {
    await fs.access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function listDir(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).sort();
  } catch {
    return [];
  }
}
