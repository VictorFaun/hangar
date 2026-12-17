/**
 * Problemas conocidos de las apps que hangar reconoce por su mensaje de error (respuesta del
 * healthcheck o log de errores) y explica con una ayuda concreta. También avisa en el deploy,
 * antes de que falle, cuando la configuración de la app lo hace probable.
 */
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { exists, readText } from './fsx';

export interface KnownIssue {
  id: string;
  pattern: RegExp;
  hint: string;
}

/** MySQL 8 + mysql2 por 127.0.0.1 sin TLS (D-091). */
export const MYSQL2_KEY_HINT =
  'la app no se puede autenticar en MySQL 8 (caching_sha2_password) por 127.0.0.1 sin TLS. Con mysql2, agrega allowPublicKeyRetrieval: true a la conexión (ver docs/uso.md, "Base de datos")';

export const KNOWN_ISSUES: KnownIssue[] = [
  {
    id: 'mysql-public-key',
    pattern: /RSA public key|allowPublicKeyRetrieval|Public Key Retrieval is not allowed|caching_sha2_password[^\n]{0,80}(secure connection|TLS)/i,
    hint: MYSQL2_KEY_HINT,
  },
];

/** La ayuda del primer problema conocido que aparece en el texto. */
export function hintFor(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return KNOWN_ISSUES.find((k) => k.pattern.test(text))?.hint;
}

/** Últimos bytes de un archivo (por ejemplo, un log), sin leerlo entero. */
export async function readTail(file: string, bytes = 64 * 1024): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, size - length);
    return buf.toString('utf8');
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

const SOURCE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts']);
const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_FILES = 3000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Alguna de estas opciones en el código indica que la conexión ya está resuelta. */
const MYSQL2_OPTIONS = /allowPublicKeyRetrieval|serverPublicKey|\bssl\s*[:=]/;

/**
 * Aviso para el deploy: la app depende de mysql2 y en su código no aparece
 * `allowPublicKeyRetrieval`, `serverPublicKey` ni `ssl`. No bloquea el deploy.
 */
export async function mysql2Warning(releaseDir: string): Promise<string | undefined> {
  const pkg = await readText(path.join(releaseDir, 'package.json'));
  if (!pkg) return undefined;
  let deps: Record<string, unknown>;
  try {
    deps = (JSON.parse(pkg) as { dependencies?: Record<string, unknown> }).dependencies ?? {};
  } catch {
    return undefined;
  }
  if (!('mysql2' in deps) && !(await exists(path.join(releaseDir, 'node_modules', 'mysql2')))) return undefined;

  let seen = 0;
  const stack = [releaseDir];
  while (stack.length > 0 && seen < MAX_FILES) {
    const dir = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(full);
        continue;
      }
      if (!e.isFile() || !SOURCE_EXT.has(path.extname(e.name))) continue;
      if (++seen > MAX_FILES) break;
      const stat = await fs.stat(full).catch(() => undefined);
      if (!stat || stat.size > MAX_FILE_BYTES) continue;
      if (MYSQL2_OPTIONS.test(await fs.readFile(full, 'utf8').catch(() => ''))) return undefined;
    }
  }
  return 'la app usa mysql2 y su código no menciona allowPublicKeyRetrieval ni ssl: después de cada reinicio de MySQL dejará de conectarse a la base. Agrega allowPublicKeyRetrieval: true a la conexión (ver docs/uso.md, "Base de datos"). Si ya lo resolviste de otra forma, ignora este aviso';
}
