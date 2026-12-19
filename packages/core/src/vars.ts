/**
 * Variables de entorno de las APIs (especificación 8): `shared/.env` con un bloque generado
 * y otro del usuario, `.env.migrate` y la copia cifrada con age antes de cada cambio.
 */
import { randomBytes, randomInt } from 'node:crypto';
import path from 'node:path';
import type { ResolvedEnv } from './config/types';
import { InvalidInputError } from './errors';
import { ensureDir, readText, writeFile } from './fsx';
import { APPS_USER, dbAppUser, dbMigUser, RE, type EnvId } from './naming';
import { mutate, query, type Sys } from './sys';

export const GENERATED_MARK = '# --- hangar: generado, no editar ---';
export const USER_MARK = '# --- tus variables ---';

export interface EnvEntry {
  key: string;
  value: string;
}

export interface EnvFile {
  generated: EnvEntry[];
  /** Líneas del bloque del usuario tal como están (con comentarios). */
  userLines: string[];
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Contraseña aleatoria de 32 caracteres alfanuméricos (segura en URLs y shells). */
export function randomPassword(length = 32): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALNUM[randomInt(ALNUM.length)];
  return out;
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

/** Parsea el valor de una línea KEY=valor (sin comillas, con comillas dobles o simples). */
export function parseValue(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    return v.slice(1, -1).replace(/\\(["\\nrt])/g, (_m, c: string) => ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' })[c] ?? c);
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1);
  const hash = v.search(/\s#/);
  return (hash >= 0 ? v.slice(0, hash) : v).trim();
}

/** Escribe un valor: sin comillas si es simple; si no, entre comillas dobles con escapes. */
export function formatValue(value: string): string {
  if (/^[A-Za-z0-9_./:@%+,=-]*$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

export function parseLine(line: string): EnvEntry | undefined {
  const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
  if (!m) return undefined;
  return { key: m[1]!, value: parseValue(m[2]!) };
}

export function parseEnvFile(text: string): EnvFile {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const gi = lines.indexOf(GENERATED_MARK);
  const ui = lines.indexOf(USER_MARK);
  if (gi === -1 || ui === -1 || ui < gi) {
    // Archivo sin marcadores (por ejemplo, copiado de una app antigua): todo es del usuario.
    return { generated: [], userLines: trimTrailing(lines) };
  }
  const generated = lines
    .slice(gi + 1, ui)
    .map(parseLine)
    .filter((e): e is EnvEntry => Boolean(e));
  return { generated, userLines: trimTrailing(lines.slice(ui + 1)) };
}

function trimTrailing(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop();
  return out;
}

export function serializeEnvFile(f: EnvFile): string {
  const gen = f.generated.map((e) => `${e.key}=${formatValue(e.value)}`);
  return [GENERATED_MARK, ...gen, USER_MARK, ...f.userLines].join('\n') + '\n';
}

/** Variables del usuario (bloque propio), en orden. */
export function userEntries(f: EnvFile): EnvEntry[] {
  return f.userLines.map(parseLine).filter((e): e is EnvEntry => Boolean(e));
}

/** Todas las variables (las del usuario ganan a las generadas si se repiten). */
export function allEntries(f: EnvFile): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of f.generated) out[e.key] = e.value;
  for (const e of userEntries(f)) out[e.key] = e.value;
  return out;
}

export function setUserVar(f: EnvFile, key: string, value: string): EnvFile {
  if (!RE.envKey.test(key)) throw new InvalidInputError(`nombre de variable inválido: "${key}"`);
  if (f.generated.some((e) => e.key === key)) throw new InvalidInputError(`${key} la genera hangar: no se puede cambiar con vars set`);
  const line = `${key}=${formatValue(value)}`;
  const idx = f.userLines.findIndex((l) => parseLine(l)?.key === key);
  const userLines = [...f.userLines];
  if (idx >= 0) userLines[idx] = line;
  else userLines.push(line);
  return { ...f, userLines };
}

export function unsetUserVar(f: EnvFile, key: string): { file: EnvFile; removed: boolean } {
  const userLines = f.userLines.filter((l) => parseLine(l)?.key !== key);
  return { file: { ...f, userLines }, removed: userLines.length !== f.userLines.length };
}

export function idOf(u: ResolvedEnv): EnvId {
  return { app: u.app, ...(u.component ? { component: u.component } : {}), env: u.env };
}

/** Bloque generado del .env de una API. Conserva la contraseña existente. */
export function generatedBlock(u: ResolvedEnv, port: number, dbPassword?: string): EnvEntry[] {
  const out: EnvEntry[] = [
    { key: 'NODE_ENV', value: 'production' },
    { key: 'APP_ENV', value: u.env },
    { key: 'PORT', value: String(port) },
  ];
  if (u.url) out.push({ key: 'APP_URL', value: u.url });
  if (u.database) {
    out.push(
      { key: 'DB_HOST', value: '127.0.0.1' },
      { key: 'DB_PORT', value: '3306' },
      { key: 'DB_NAME', value: u.database },
      { key: 'DB_USER', value: dbAppUser(u.database) },
      { key: 'DB_PASSWORD', value: dbPassword ?? randomPassword() },
    );
  }
  return out;
}

export function migrateEnvContent(database: string, password: string): string {
  return [
    '# Generado por hangar: credenciales del usuario de migraciones. Nunca se enlaza en la release.',
    'DB_HOST=127.0.0.1',
    'DB_PORT=3306',
    `DB_NAME=${database}`,
    `DB_USER=${dbMigUser(database)}`,
    `DB_PASSWORD=${password}`,
    '',
  ].join('\n');
}

export async function readEnvFile(sys: Sys, id: EnvId): Promise<EnvFile | undefined> {
  const text = await readText(sys.paths.envFile(id));
  return text === undefined ? undefined : parseEnvFile(text);
}

export async function readMigrateEnv(sys: Sys, id: EnvId): Promise<Record<string, string> | undefined> {
  const text = await readText(sys.paths.envMigrateFile(id));
  if (text === undefined) return undefined;
  return allEntries(parseEnvFile(text));
}

/** Clave pública de age derivada de secrets/backup.age.key. */
export async function ageRecipient(sys: Sys): Promise<string | undefined> {
  const key = sys.paths.secretFile('backup.age.key');
  const text = await readText(key).catch(() => undefined);
  if (text === undefined) return undefined;
  const pub = /public key: (age1[0-9a-z]+)/.exec(text)?.[1];
  if (pub) return pub;
  const r = await query(sys, 'age-keygen', ['-y', key]);
  return r.exitCode === 0 ? r.stdout.trim() : undefined;
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/**
 * Guarda una copia cifrada con age del .env actual antes de cambiarlo
 * (`/var/backups/hangar/<unidad>/<entorno>/env/<fecha>.env.age`).
 */
export async function backupEnvFile(sys: Sys, id: EnvId, reason: string): Promise<string | undefined> {
  const current = await readText(sys.paths.envFile(id));
  if (current === undefined) return undefined;
  const recipient = await ageRecipient(sys);
  if (!recipient) {
    sys.log.warn(`no hay clave age (${sys.paths.secretFile('backup.age.key')}): no se guarda copia cifrada del .env`);
    return undefined;
  }
  const dir = sys.paths.envBackupsDir(id);
  await ensureDir(sys, dir, { mode: 0o700, owner: 'root', group: 'root' });
  const out = path.join(dir, `${stamp(sys.now())}-${reason}.env.age`);
  const r = await mutate(sys, 'age', ['-r', recipient, '-o', out], { input: current }, 'copia cifrada del .env');
  if (r.exitCode !== 0) throw new Error(`no se pudo cifrar la copia del .env: ${r.stderr}`);
  return out;
}

/** Escribe el .env de un entorno (600, dueño apps). */
export async function writeEnvFile(sys: Sys, id: EnvId, f: EnvFile): Promise<boolean> {
  return writeFile(sys, sys.paths.envFile(id), serializeEnvFile(f), { mode: 0o600, owner: APPS_USER, group: APPS_USER, secret: true });
}

/** Lista de claves con el valor oculto (para `vars list`). */
export function maskedList(f: EnvFile): { key: string; source: 'hangar' | 'usuario'; value: string }[] {
  const mask = (v: string) => (v.length === 0 ? '(vacío)' : '••••••');
  return [
    ...f.generated.map((e) => ({ key: e.key, source: 'hangar' as const, value: ['NODE_ENV', 'APP_ENV', 'PORT', 'APP_URL', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER'].includes(e.key) ? e.value : mask(e.value) })),
    ...userEntries(f).map((e) => ({ key: e.key, source: 'usuario' as const, value: mask(e.value) })),
  ];
}
