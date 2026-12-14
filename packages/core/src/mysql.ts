/**
 * MySQL (especificación 9): administración como root por socket con el cliente `mysql`.
 * El SQL va por la entrada estándar, nunca en los argumentos (no queda visible en `ps`).
 * Los identificadores ya pasaron por las expresiones de naming; igual se citan con backticks.
 */
import * as fs from 'node:fs/promises';
import { HangarError } from './errors';
import { dbAppUser, dbMigUser, RE } from './naming';
import { query, record, type Sys } from './sys';

export function sqlId(name: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new HangarError(`identificador SQL inválido: ${name}`);
  return `\`${name}\``;
}

export function sqlString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

const ROOT_ARGS = ['--protocol=socket', '-uroot', '--batch', '--skip-column-names'];

/** Consulta de solo lectura como root. Devuelve filas separadas por tab. */
export async function rootQuery(sys: Sys, sql: string): Promise<string[][]> {
  const r = await query(sys, 'mysql', ROOT_ARGS, { input: sql });
  if (r.exitCode !== 0) throw new HangarError(`MySQL: ${r.stderr.trim() || 'error'}`);
  return r.stdout
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => l.split('\t'));
}

/** Sentencias que cambian algo, como root. En --dry-run solo se registran. */
export async function rootExec(sys: Sys, statements: string[], description: string): Promise<void> {
  if (statements.length === 0) return;
  record(sys, { action: 'sql', target: description, detail: statements.map(redactPasswords).join(' ') });
  if (sys.dryRun) return;
  const r = await sys.runner.run('mysql', ROOT_ARGS, { input: statements.join('\n') + '\n' });
  if (r.exitCode !== 0) throw new HangarError(`MySQL (${description}): ${r.stderr.trim() || 'error'}`);
}

function redactPasswords(sql: string): string {
  return sql.replace(/IDENTIFIED BY '[^']*'/g, "IDENTIFIED BY '***'");
}

export async function databaseExists(sys: Sys, database: string): Promise<boolean> {
  const rows = await rootQuery(sys, `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ${sqlString(database)};`);
  return rows.length > 0;
}

export async function existingUsers(sys: Sys, users: string[]): Promise<Set<string>> {
  if (users.length === 0) return new Set();
  const rows = await rootQuery(sys, `SELECT CONCAT(User, '@', Host) FROM mysql.user WHERE User IN (${users.map(sqlString).join(', ')});`);
  return new Set(rows.map((r) => r[0]!));
}

const HOSTS = ['localhost', '127.0.0.1'];
const APP_PRIVILEGES = 'SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES, LOCK TABLES';

export interface DbProvision {
  createdDatabase: boolean;
  adopted: boolean;
  createdUsers: string[];
}

/**
 * Crea la base (si no existe) y los dos usuarios con sus permisos. Si la base ya existía
 * no se toca: solo se crean los usuarios. Si un usuario ya existe, no se cambia.
 */
export async function ensureDatabase(sys: Sys, database: string, appPassword: string, migPassword: string): Promise<DbProvision> {
  if (!RE.database.test(database)) throw new HangarError(`nombre de base inválido: ${database}`);
  const app = dbAppUser(database);
  const mig = dbMigUser(database);
  const exists = await databaseExists(sys, database);
  const have = await existingUsers(sys, [app, mig]);
  const stmts: string[] = [];
  if (!exists) stmts.push(`CREATE DATABASE IF NOT EXISTS ${sqlId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
  const created: string[] = [];
  for (const [user, password, privileges] of [
    [app, appPassword, APP_PRIVILEGES],
    [mig, migPassword, 'ALL PRIVILEGES'],
  ] as const) {
    for (const host of HOSTS) {
      if (have.has(`${user}@${host}`)) continue;
      stmts.push(`CREATE USER IF NOT EXISTS ${sqlString(user)}@${sqlString(host)} IDENTIFIED BY ${sqlString(password)};`);
      stmts.push(`GRANT ${privileges} ON ${sqlId(database)}.* TO ${sqlString(user)}@${sqlString(host)};`);
      created.push(`${user}@${host}`);
    }
  }
  if (stmts.length > 0) {
    stmts.push('FLUSH PRIVILEGES;');
    await rootExec(sys, stmts, `base ${database} y sus usuarios`);
  }
  return { createdDatabase: !exists, adopted: exists, createdUsers: created };
}

/** Cambia la contraseña de los usuarios de la app o de migraciones. */
export async function setUserPassword(sys: Sys, user: string, password: string): Promise<void> {
  await rootExec(sys, HOSTS.map((h) => `ALTER USER ${sqlString(user)}@${sqlString(h)} IDENTIFIED BY ${sqlString(password)};`), `contraseña de ${user}`);
}

/** Borra los usuarios y, si `dropDatabase`, la base. Nunca se llama para bases adoptadas. */
export async function dropDatabase(sys: Sys, database: string, dropDb: boolean): Promise<void> {
  const stmts = [dbAppUser(database), dbMigUser(database)].flatMap((u) => HOSTS.map((h) => `DROP USER IF EXISTS ${sqlString(u)}@${sqlString(h)};`));
  if (dropDb) stmts.unshift(`DROP DATABASE IF EXISTS ${sqlId(database)};`);
  await rootExec(sys, stmts, dropDb ? `borrar base ${database} y sus usuarios` : `borrar usuarios de ${database}`);
}

export const DUMP_ARGS = ['--single-transaction', '--routines', '--triggers', '--set-gtid-purged=OFF', '--no-tablespaces'];

export interface Credentials {
  user: string;
  password: string;
  host?: string;
  port?: string;
}

/** Archivo temporal de opciones de MySQL con credenciales (600), para no pasarlas por argumentos. */
async function withDefaultsFile<T>(sys: Sys, creds: Credentials | undefined, fn: (args: string[]) => Promise<T>): Promise<T> {
  if (!creds) return fn(['--protocol=socket', '-uroot']);
  const dir = await fs.mkdtemp(`${sys.paths.tmpDir}/mycnf-`).catch(async () => fs.mkdtemp('/tmp/hangar-mycnf-'));
  const file = `${dir}/my.cnf`;
  const content = `[client]\nuser=${creds.user}\npassword="${creds.password.replace(/["\\]/g, '\\$&')}"\nhost=${creds.host ?? '127.0.0.1'}\nport=${creds.port ?? '3306'}\n`;
  await fs.writeFile(file, content, { mode: 0o600 });
  try {
    return await fn([`--defaults-extra-file=${file}`]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Script fijo para los dumps: los datos (archivo, credenciales, base) van como argumentos
 * posicionales, nunca dentro del texto del script. pipefail hace que falle si falla mysqldump.
 */
const DUMP_SCRIPT = 'set -o pipefail; out="$1"; shift; umask 077; mysqldump "$@" | gzip -c > "$out.partial" && mv -f "$out.partial" "$out" || { rm -f "$out.partial"; exit 1; }';
const RESTORE_SCRIPT = 'set -o pipefail; in="$1"; shift; gunzip -c "$in" | mysql "$@"';

/**
 * Dump comprimido con gzip. Como root por socket o con credenciales (el deploy, que corre
 * como apps, usa las de migraciones). En --dry-run solo se registra.
 */
export async function dumpDatabase(sys: Sys, database: string, outFile: string, creds?: Credentials): Promise<void> {
  record(sys, { action: 'exec', target: `mysqldump ${database}`, detail: `→ ${outFile}` });
  if (sys.dryRun) return;
  await withDefaultsFile(sys, creds, async (auth) => {
    const r = await sys.runner.run('bash', ['-c', DUMP_SCRIPT, 'hangar-dump', outFile, ...auth, ...DUMP_ARGS, database], { timeoutMs: 3_600_000 });
    if (r.exitCode !== 0) throw new HangarError(`mysqldump de ${database} falló: ${r.stderr.trim()}`);
  });
}

/** Restaura un dump .sql.gz en una base (como root o con credenciales). */
export async function restoreDatabase(sys: Sys, database: string, inFile: string, creds?: Credentials): Promise<void> {
  record(sys, { action: 'exec', target: `restaurar ${database}`, detail: `← ${inFile}` });
  if (sys.dryRun) return;
  await withDefaultsFile(sys, creds, async (auth) => {
    const r = await sys.runner.run('bash', ['-c', RESTORE_SCRIPT, 'hangar-restore', inFile, ...auth, database], { timeoutMs: 3_600_000 });
    if (r.exitCode !== 0) throw new HangarError(`la restauración de ${database} falló: ${r.stderr.trim()}`);
  });
}

/** Vacía una base (borra y vuelve a crear, conservando usuarios y permisos). */
export async function emptyDatabase(sys: Sys, database: string): Promise<void> {
  await rootExec(
    sys,
    [`DROP DATABASE IF EXISTS ${sqlId(database)};`, `CREATE DATABASE ${sqlId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`],
    `vaciar ${database}`,
  );
}


/**
 * Ejecuta SQL con un usuario de la app (por ejemplo el de migraciones). El SQL va por stdin
 * y las credenciales en un archivo temporal 600.
 */
export async function sqlAs(sys: Sys, creds: Credentials, database: string, sql: string, opts: { user?: string; timeoutMs?: number } = {}): Promise<string[][]> {
  return withDefaultsFile(sys, creds, async (auth) => {
    const r = await sys.runner.run('mysql', [...auth, '--batch', '--skip-column-names', database], {
      input: sql,
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    if (r.exitCode !== 0) throw new HangarError(r.stderr.trim() || 'error de MySQL');
    return r.stdout
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => l.split('\t'));
  });
}
