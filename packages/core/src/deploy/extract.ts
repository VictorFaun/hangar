/**
 * Paquetes de deploy (especificación 5): se reciben en /var/lib/hangar/tmp con un máximo de
 * 500 MB y se extraen rechazando rutas absolutas, `..`, enlaces que salgan de la release,
 * extracción a través de enlaces y archivos de dispositivo. La extracción la hace hangar
 * (no `tar` del sistema) para validar cada entrada antes de escribirla.
 */
import { randomBytes } from 'node:crypto';
import { createWriteStream, openAsBlob } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { entries } from 'tar';
import { InvalidInputError } from '../errors';
import type { Sys } from '../sys';

export const MAX_PACKAGE_BYTES = 500 * 1024 * 1024;
/** Límite del contenido descomprimido (contra bombas de compresión). */
export const MAX_UNPACKED_BYTES = 4 * 1024 * 1024 * 1024;
export const MAX_ENTRIES = 300_000;

export class PackageError extends InvalidInputError {
  constructor(message: string) {
    super(`paquete rechazado: ${message}`);
    this.name = 'PackageError';
  }
}

/** Guarda la entrada estándar en tmp/ (600), cortando si supera el máximo. */
export async function receivePackage(sys: Sys, input: AsyncIterable<Uint8Array>, maxBytes = MAX_PACKAGE_BYTES): Promise<string> {
  await fs.mkdir(sys.paths.tmpDir, { recursive: true });
  const file = path.join(sys.paths.tmpDir, `upload-${randomBytes(6).toString('hex')}.tar.gz`);
  let total = 0;
  const limited = async function* () {
    for await (const chunk of input) {
      total += chunk.length;
      if (total > maxBytes) throw new PackageError(`supera el máximo de ${Math.round(maxBytes / 1024 / 1024)} MB`);
      yield chunk;
    }
  };
  try {
    await pipeline(Readable.from(limited()), createWriteStream(file, { mode: 0o600 }));
  } catch (err) {
    await fs.rm(file, { force: true });
    throw err;
  }
  if (total === 0) {
    await fs.rm(file, { force: true });
    throw new PackageError('está vacío');
  }
  return file;
}

/**
 * Ruta relativa y normalizada de una entrada. Rechaza absolutas, unidades de Windows,
 * barras invertidas, `..` y caracteres nulos. Devuelve '' para la raíz.
 */
export function safeEntryPath(raw: string): string {
  if (raw.includes('\0')) throw new PackageError(`ruta con caracteres nulos`);
  if (raw.includes('\\')) throw new PackageError(`ruta con barras invertidas: ${raw}`);
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new PackageError(`ruta absoluta: ${raw}`);
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) throw new PackageError(`ruta con "..": ${raw}`);
  return parts.join('/');
}

/** El destino de un enlace simbólico debe quedar dentro de la release. */
export function symlinkInside(entryRel: string, linkpath: string): boolean {
  if (linkpath.startsWith('/') || linkpath.includes('\\') || linkpath.includes('\0') || /^[A-Za-z]:/.test(linkpath)) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(entryRel), linkpath));
  return resolved !== '..' && !resolved.startsWith('../');
}

export interface ExtractResult {
  files: number;
  bytes: number;
}

/**
 * Extrae un .tar.gz en `dest` (que no debe existir). Si algo no es válido, borra `dest`
 * y lanza PackageError (código 2). Archivos 644 (755 si eran ejecutables), carpetas 755.
 */
export async function extractPackage(file: string, dest: string): Promise<ExtractResult> {
  try {
    await fs.mkdir(dest, { mode: 0o755 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new PackageError(`la release ${path.basename(dest)} ya existe`);
    throw err;
  }
  const links = new Set<string>();
  let files = 0;
  let bytes = 0;
  try {
    const blob = await openAsBlob(file);
    for await (const e of entries(blob)) {
      if (e.ignore) continue;
      if (++files > MAX_ENTRIES) throw new PackageError(`tiene más de ${MAX_ENTRIES} entradas`);
      const rel = safeEntryPath(e.path);
      if (rel === '') {
        if (e.type !== 'Directory') throw new PackageError('entrada raíz inválida');
        continue;
      }
      // Nunca se escribe a través de un enlace creado por el mismo paquete.
      const parts = rel.split('/');
      for (let i = 1; i <= parts.length; i++) {
        if (links.has(parts.slice(0, i).join('/')) && !(i === parts.length && e.type === 'SymbolicLink')) {
          throw new PackageError(`escribe a través de un enlace: ${rel}`);
        }
      }
      const target = path.join(dest, ...parts);
      switch (e.type) {
        case 'Directory':
          await fs.mkdir(target, { recursive: true, mode: 0o755 });
          break;
        case 'File':
        case 'OldFile':
        case 'ContiguousFile': {
          bytes += e.size;
          if (bytes > MAX_UNPACKED_BYTES) throw new PackageError('descomprimido supera el máximo de 4 GB');
          await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
          await removeIfFile(target);
          const mode = (e.mode ?? 0o644) & 0o111 ? 0o755 : 0o644;
          await writeBody(e.body, target, mode);
          await fs.chmod(target, mode);
          break;
        }
        case 'SymbolicLink': {
          const lp = e.linkpath ?? '';
          if (!symlinkInside(rel, lp)) throw new PackageError(`enlace que sale de la release: ${rel} → ${lp}`);
          await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
          await removeIfFile(target);
          await fs.symlink(lp, target);
          links.add(rel);
          break;
        }
        case 'Link': {
          const src = safeEntryPath(e.linkpath ?? '');
          if (src === '' || [...links].some((l) => src === l || src.startsWith(`${l}/`))) throw new PackageError(`enlace duro inválido: ${rel}`);
          const srcAbs = path.join(dest, ...src.split('/'));
          const st = await fs.lstat(srcAbs).catch(() => undefined);
          if (!st?.isFile()) throw new PackageError(`enlace duro a algo que no es un archivo de la release: ${rel} → ${src}`);
          await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
          await removeIfFile(target);
          await fs.link(srcAbs, target);
          break;
        }
        default:
          throw new PackageError(`tipo de entrada no permitido (${e.type}): ${rel}`);
      }
    }
    if (files === 0) throw new PackageError('está vacío o no es un .tar.gz');
  } catch (err) {
    await fs.rm(dest, { recursive: true, force: true });
    if (err instanceof PackageError) throw err;
    throw new PackageError(`no se pudo leer como .tar.gz (${(err as Error).message})`);
  }
  return { files, bytes };
}

async function removeIfFile(target: string): Promise<void> {
  const st = await fs.lstat(target).catch(() => undefined);
  if (!st) return;
  if (st.isDirectory()) throw new PackageError(`una entrada reemplaza una carpeta: ${target}`);
  await fs.rm(target, { force: true });
}

async function writeBody(body: ReadableStream<Uint8Array>, target: string, mode: number): Promise<void> {
  const fh = await fs.open(target, 'wx', mode);
  try {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await fh.write(value);
    }
  } finally {
    await fh.close();
  }
}
