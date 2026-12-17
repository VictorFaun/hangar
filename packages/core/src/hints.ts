/**
 * Problemas conocidos de las apps (D-095, D-096). Hangar los reconoce por su mensaje de error
 * (respuesta del healthcheck o log de errores) y los explica con una ayuda concreta. También
 * avisa en el deploy, antes de que fallen, cuando el paquete los hace probables.
 */
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { exists, readText } from './fsx';
import { pm2List } from './pm2';
import { query, type Sys } from './sys';

export interface KnownIssue {
  id: string;
  pattern: RegExp;
  hint: (m: RegExpExecArray) => string;
}

const DB_VARS = 'DB_HOST, DB_PORT, DB_NAME, DB_USER y DB_PASSWORD';
const DOC = '(ver docs/uso.md, "Base de datos")';

/** MySQL 8 + mysql2 por 127.0.0.1 sin TLS (D-091). */
export const MYSQL2_KEY_HINT = `la app no se puede autenticar en MySQL 8 (caching_sha2_password) por 127.0.0.1 sin TLS. Con mysql2, agrega allowPublicKeyRetrieval: true a la conexión ${DOC}`;

/** El orden importa: gana el primero que aparece en el texto. */
export const KNOWN_ISSUES: KnownIssue[] = [
  {
    id: 'mysqljs-auth',
    pattern: /ER_NOT_SUPPORTED_AUTH_MODE|Client does not support authentication protocol requested by server/,
    hint: () => `la app usa el paquete mysql (mysqljs), que no soporta la autenticación de MySQL 8 (caching_sha2_password). Cámbialo por mysql2, que tiene casi la misma API, con allowPublicKeyRetrieval: true ${DOC}`,
  },
  {
    id: 'mysql-public-key',
    pattern: /RSA public key|allowPublicKeyRetrieval|Public Key Retrieval is not allowed|caching_sha2_password[^\n]{0,80}(secure connection|TLS)/i,
    hint: () => MYSQL2_KEY_HINT,
  },
  {
    id: 'mysql-ipv6-localhost',
    pattern: /ECONNREFUSED ::1:3306/,
    hint: () => 'la app se conecta a "localhost", que Node resuelve como ::1 (IPv6), y MySQL escucha solo en 127.0.0.1. Usa DB_HOST del .env (127.0.0.1)',
  },
  {
    id: 'mysql-refused',
    pattern: /ECONNREFUSED 127\.0\.0\.1:3306/,
    hint: () => 'MySQL no acepta conexiones: revísalo con sudo systemctl status mysql',
  },
  {
    id: 'host-not-found',
    pattern: /getaddrinfo (?:ENOTFOUND|EAI_AGAIN) ([A-Za-z0-9._-]+)/,
    hint: (m) => `la app intenta conectarse a "${m[1]}", que no existe desde este servidor. Si es la base de datos, usa DB_HOST del .env (127.0.0.1)`,
  },
  {
    id: 'mysql-access-denied',
    pattern: /Access denied for user '([^']*)'|ER_ACCESS_DENIED_ERROR/,
    hint: (m) => `MySQL rechazó ${m[1] ? `el usuario "${m[1]}"` : 'el usuario o la contraseña'}: la app debe usar ${DB_VARS} del .env, que genera hangar`,
  },
  {
    id: 'mysql-unknown-database',
    pattern: /Unknown database '([^']+)'|ER_BAD_DB_ERROR/,
    hint: (m) => `${m[1] ? `la base "${m[1]}" no existe` : 'la base no existe'}: la app debe usar DB_NAME del .env`,
  },
  {
    id: 'module-not-found',
    pattern: /Cannot find (?:module|package) '([^']+)'/,
    hint: (m) =>
      /^[./]/.test(m[1]!)
        ? `no se encuentra el archivo ${m[1]}: revisa que el paquete del deploy lo incluya (por ejemplo, la carpeta compilada dist/)`
        : `falta el paquete ${m[1]} en producción. Hangar instala con npm ci --omit=dev: debe estar en dependencies (no en devDependencies) y en package-lock.json`,
  },
  {
    id: 'require-esm',
    pattern: /ERR_REQUIRE_ESM/,
    hint: () => 'un paquete funciona solo como módulo ES y la app lo carga con require(). Usa import, una versión anterior del paquete, o Node 22.12 o superior (node: en el registro), que acepta require() de módulos ES',
  },
  {
    id: 'port-in-use',
    pattern: /EADDRINUSE[^\n]*?:(\d+)/,
    hint: (m) => `el puerto ${m[1]} ya está en uso: la app debe escuchar en process.env.PORT (hangar le asigna uno propio)`,
  },
];

/** La ayuda del primer problema conocido que aparece en el texto. */
export function hintFor(text: string | undefined): string | undefined {
  if (!text) return undefined;
  for (const k of KNOWN_ISSUES) {
    const m = k.pattern.exec(text);
    if (m) return k.hint(m);
  }
  return undefined;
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

// ---------------------------------------------------------------------------
// Puerto: la app no escucha donde hangar espera
// ---------------------------------------------------------------------------

/** Puertos TCP en escucha de un proceso, desde la salida de `ss -Hltnp`. */
export function parseListeningPorts(ss: string, pid: number): number[] {
  const ports = new Set<number>();
  for (const line of ss.split('\n')) {
    if (!line.includes(`pid=${pid},`)) continue;
    const local = line.trim().split(/\s+/)[3] ?? '';
    const port = Number(local.slice(local.lastIndexOf(':') + 1));
    if (Number.isInteger(port) && port > 0) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

/**
 * Si el healthcheck no respondió: mira en PM2 si el proceso está en línea y en qué puertos
 * escucha. Devuelve la ayuda, o undefined si no encontró nada concreto.
 */
export async function diagnosePort(sys: Sys, processName: string, port: number): Promise<string | undefined> {
  const proc = (await pm2List(sys)).find((p) => p.name === processName);
  if (!proc) return undefined;
  if (proc.status !== 'online') return `el proceso está ${proc.status} en PM2: la app se cae al arrancar (mira el log de errores con hangar logs)`;
  if (!proc.pid) return undefined;
  const ss = await query(sys, 'ss', ['-Hltnp']);
  if (ss.exitCode !== 0) return undefined;
  const ports = parseListeningPorts(ss.stdout, proc.pid);
  if (ports.includes(port)) return undefined;
  if (ports.length === 0) return `la app está en línea pero no abrió ningún puerto: debe llamar a listen(process.env.PORT) (hangar le asigna ${port})`;
  return `la app escucha en ${ports.length === 1 ? 'el puerto' : 'los puertos'} ${ports.join(', ')} y no en ${port}: debe usar process.env.PORT, que hangar le asigna`;
}

// ---------------------------------------------------------------------------
// Avisos del deploy
// ---------------------------------------------------------------------------

const SOURCE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts']);
const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_FILES = 3000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Alguna de estas opciones en el código indica que la conexión a MySQL 8 ya está resuelta. */
const MYSQL2_OPTIONS = /allowPublicKeyRetrieval|serverPublicKey|\bssl\s*[:=]/;
const ENV_USE = /process\.env\.([A-Z_][A-Z0-9_]*)|process\.env\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g;
/** Nombres habituales de variables de la base que hangar no entrega (entrega DB_*). */
const DB_ALIASES = new Set([
  'DATABASE_URL', 'DB_URL', 'MYSQL_URL', 'DATABASE_HOST', 'DATABASE_PORT', 'DATABASE_USER', 'DATABASE_USERNAME', 'DATABASE_PASSWORD', 'DATABASE_NAME',
  'MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE', 'MYSQL_DB', 'MYSQLHOST', 'MYSQLUSER', 'MYSQLPASSWORD', 'MYSQLDATABASE',
  'DB_HOSTNAME', 'DB_USERNAME', 'DB_PASS', 'DB_DATABASE', 'DB_SCHEMA',
]);
const FIXED_LISTEN = /\.listen\(\s*(\d{2,5})\s*[,)]/;

interface SourceScan {
  /** Variables de entorno que el código lee. */
  envVars: Set<string>;
  mysql2Options: boolean;
  /** Primer puerto fijo pasado a listen(), si hay. */
  fixedPort?: number;
}

/** Recorre el código de la release (sin node_modules), con límites de cantidad y tamaño. */
async function scanSource(releaseDir: string): Promise<SourceScan> {
  const scan: SourceScan = { envVars: new Set(), mysql2Options: false };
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
      const text = await fs.readFile(full, 'utf8').catch(() => '');
      if (MYSQL2_OPTIONS.test(text)) scan.mysql2Options = true;
      for (const m of text.matchAll(ENV_USE)) scan.envVars.add((m[1] ?? m[2])!);
      if (scan.fixedPort === undefined) {
        const listen = FIXED_LISTEN.exec(text);
        if (listen) scan.fixedPort = Number(listen[1]);
      }
    }
  }
  return scan;
}

// --- Rangos de engines.node (lo que se usa en la práctica; si no se entiende, no se avisa) ---

type Version = [number, number, number];

function parseVersion(text: string): Version | undefined {
  const m = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i.exec(text.trim());
  if (!m) return undefined;
  const n = (s: string | undefined) => (s === undefined || /^[x*]$/i.test(s) ? 0 : Number(s));
  return [Number(m[1]), n(m[2]), n(m[3])];
}

function cmp(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** La primera versión después de las partes indicadas: next([22,1,0], 2) = [22,2,0]. */
function next(base: Version, parts: number): Version {
  const out: Version = [base[0], base[1], base[2]];
  out[parts - 1]! += 1;
  for (let i = parts; i < 3; i++) out[i] = 0;
  return out;
}

/** Un comparador: >=, >, <=, <, =, ^, ~, x-ranges y versiones parciales. */
function satisfiesOne(v: Version, comp: string): boolean | undefined {
  if (comp === '*' || comp === '' || /^x$/i.test(comp)) return true;
  const m = /^(>=|<=|>|<|=|\^|~)?(v?\d+(?:\.(?:\d+|x|\*)){0,2})$/i.exec(comp);
  if (!m) return undefined;
  const op = m[1] ?? '';
  const raw = m[2]!;
  const base = parseVersion(raw)!;
  const parts = raw.replace(/^v/, '').split('.').filter((p) => !/^[x*]$/i.test(p)).length;
  switch (op) {
    case '>=':
      return cmp(v, base) >= 0;
    case '>':
      // Con versión parcial, ">22" es ">=23.0.0" y ">22.1" es ">=22.2.0".
      return parts < 3 ? cmp(v, next(base, parts)) >= 0 : cmp(v, base) > 0;
    case '<=':
      // "<=22" es "<23.0.0".
      return parts < 3 ? cmp(v, next(base, parts)) < 0 : cmp(v, base) <= 0;
    case '<':
      return cmp(v, base) < 0;
    case '^':
      return v[0] === base[0] && cmp(v, base) >= 0;
    case '~':
      return v[0] === base[0] && (parts < 2 || v[1] === base[1]) && cmp(v, base) >= 0;
    default:
      // "22", "22.x", "22.11", "=22.11.1": iguales en las partes indicadas.
      return v.slice(0, parts).every((x, i) => x === base[i]);
  }
}

/** ¿La versión cumple el rango? undefined si el rango no se entiende (y entonces no se avisa). */
export function satisfiesNodeRange(version: string, range: string): boolean | undefined {
  const v = parseVersion(version);
  if (!v) return undefined;
  let understood = false;
  for (const alt of range.split('||')) {
    const text = alt.trim();
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
    // ">= 18 < 23" → [">=18", "<23"]
    const comps = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : text.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/);
    const results = comps.map((c) => satisfiesOne(v, c));
    if (results.some((r) => r === undefined)) continue;
    understood = true;
    if (results.every(Boolean)) return true;
  }
  return understood ? false : undefined;
}

export interface DeployWarningInput {
  /** El entorno tiene base (hangar entrega DB_* en el .env). */
  database: boolean;
  /** Variables que ya define el .env del entorno. */
  envKeys: Set<string>;
  /** Versión de Node con que corre la release (por ejemplo v24.11.0). */
  nodeVersion?: string;
}

/** Avisos para el deploy de una API: no bloquean, explican lo que probablemente fallará. */
export async function deployWarnings(releaseDir: string, input: DeployWarningInput): Promise<string[]> {
  const pkgText = await readText(path.join(releaseDir, 'package.json'));
  if (!pkgText) return [];
  let pkg: { dependencies?: Record<string, unknown>; engines?: { node?: unknown } };
  try {
    pkg = JSON.parse(pkgText) as typeof pkg;
  } catch {
    return [];
  }
  const deps = pkg.dependencies ?? {};
  const has = async (name: string) => name in deps || (await exists(path.join(releaseDir, 'node_modules', name, 'package.json')));
  const scan = await scanSource(releaseDir);
  const out: string[] = [];

  if (input.database && (await has('mysql')) && !(await has('mysql2'))) {
    out.push(`la app usa el paquete mysql (mysqljs), que no se puede conectar a MySQL 8 (caching_sha2_password). Cámbialo por mysql2, que tiene casi la misma API ${DOC}`);
  } else if (input.database && (await has('mysql2')) && !scan.mysql2Options) {
    out.push(`la app usa mysql2 y su código no menciona allowPublicKeyRetrieval ni ssl: después de cada reinicio de MySQL dejará de conectarse a la base. Agrega allowPublicKeyRetrieval: true a la conexión ${DOC}. Si ya lo resolviste de otra forma, ignora este aviso`);
  }

  if (input.database && !scan.envVars.has('DB_HOST')) {
    const missing = [...scan.envVars].filter((v) => DB_ALIASES.has(v) && !input.envKeys.has(v)).sort();
    if (missing.length > 0) {
      out.push(`la app lee ${missing.join(', ')}, que hangar no define: el .env trae ${DB_VARS}. Usa esas variables o agrega las tuyas con hangar vars set`);
    }
  }

  if (scan.fixedPort !== undefined && !scan.envVars.has('PORT')) {
    out.push(`la app parece escuchar en un puerto fijo (listen(${scan.fixedPort})) y no lee process.env.PORT: debe usar el puerto que le asigna hangar, o el healthcheck no la encontrará`);
  }

  const range = typeof pkg.engines?.node === 'string' ? pkg.engines.node.trim() : '';
  if (range && input.nodeVersion && satisfiesNodeRange(input.nodeVersion, range) === false) {
    out.push(`package.json pide Node "${range}" y el entorno usa ${input.nodeVersion}: ajusta node: en el registro de la app`);
  }
  return out;
}
