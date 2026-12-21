/**
 * Base del panel (plan 2.1): usuarios, sesiones y eventos de acceso en SQLite (node:sqlite).
 * Las acciones sobre apps no se guardan aquí: quedan en audit.log, como las de la terminal.
 */
import { PANEL_SYSTEM_USER } from '../naming';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { chown } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ForbiddenError, InvalidInputError, NotFoundError } from '../errors';
import { lookupGid, lookupUid } from '../fsx';
import type { Sys } from '../sys';
import { hashPanelPassword, newTotpSecret, otpauthUri, verifyPanelPassword, verifyTotp } from './crypto';

export type PanelRole = 'lector' | 'operador' | 'admin';
export const ROLES: readonly PanelRole[] = ['lector', 'operador', 'admin'];
const RANK: Record<PanelRole, number> = { lector: 1, operador: 2, admin: 3 };

export function roleAllows(role: PanelRole, minimum: PanelRole): boolean {
  return RANK[role] >= RANK[minimum];
}

export const PANEL_USER = /^[a-z][a-z0-9._-]{1,31}$/;

/** Límites de la especificación de seguridad del panel (plan 2.1). */
export const PANEL_LIMITS = {
  maxFailures: 5,
  lockMinutes: 15,
  idleMinutes: 30,
  maxHours: 8,
  pendingMinutes: 5,
  reauthMinutes: 5,
} as const;

export interface PanelUser {
  id: number;
  username: string;
  role: PanelRole;
  created_at: string;
  last_login?: string;
  locked_until?: string;
  totp_pending: boolean;
}

export interface PanelEvent {
  ts: string;
  username: string;
  ip: string;
  event: string;
  detail?: string;
}

export interface Session {
  username: string;
  role: PanelRole;
  csrf: string;
  createdAt: string;
  /** Última vez que confirmó el código TOTP (reautenticación). */
  reauthAt?: string;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id INTEGER PRIMARY KEY,
     username TEXT NOT NULL UNIQUE,
     role TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     totp_secret TEXT NOT NULL,
     totp_confirmed INTEGER NOT NULL DEFAULT 0,
     totp_last INTEGER NOT NULL DEFAULT -1,
     failures INTEGER NOT NULL DEFAULT 0,
     locked_until TEXT,
     created_at TEXT NOT NULL,
     last_login TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     csrf TEXT NOT NULL,
     ip TEXT NOT NULL,
     created_at TEXT NOT NULL,
     last_seen TEXT NOT NULL,
     reauth_at TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS events (
     id INTEGER PRIMARY KEY,
     ts TEXT NOT NULL,
     username TEXT NOT NULL,
     ip TEXT NOT NULL,
     event TEXT NOT NULL,
     detail TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS events_ts ON events(ts)',
];

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const minutes = (d: Date, n: number) => new Date(d.getTime() + n * 60_000);

interface UserRow {
  id: number;
  username: string;
  role: PanelRole;
  pass_hash: string;
  totp_secret: string;
  totp_confirmed: number;
  totp_last: number;
  failures: number;
  locked_until: string | null;
  created_at: string;
  last_login: string | null;
}

export class PanelStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      // Se crea con permisos 600 antes de que SQLite lo abra.
      closeSync(openSync(file, 'a', 0o600));
      chmodSync(file, 0o600);
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    for (const sql of SCHEMA) this.db.exec(sql);
  }

  close(): void {
    this.db.close();
  }

  // -------------------------------------------------------------------------- usuarios

  private row(username: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
  }

  listUsers(): PanelUser[] {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY username').all() as unknown as UserRow[];
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      role: r.role,
      created_at: r.created_at,
      ...(r.last_login ? { last_login: r.last_login } : {}),
      ...(r.locked_until ? { locked_until: r.locked_until } : {}),
      totp_pending: r.totp_confirmed === 0,
    }));
  }

  /** Crea un usuario. Devuelve el secreto TOTP y su URI (se muestran una sola vez). */
  async addUser(username: string, role: PanelRole, password: string, now: Date, issuer = 'Hangar'): Promise<{ secret: string; uri: string }> {
    if (!PANEL_USER.test(username)) throw new InvalidInputError(`usuario inválido: "${username}" (minúsculas, números, punto, guion; 2 a 32)`);
    if (!ROLES.includes(role)) throw new InvalidInputError(`rol inválido: "${role}" (lector, operador o admin)`);
    if (this.row(username)) throw new ForbiddenError(`el usuario ${username} ya existe`);
    const hash = await hashPanelPassword(password);
    const secret = newTotpSecret();
    this.db.prepare('INSERT INTO users (username, role, pass_hash, totp_secret, created_at) VALUES (?, ?, ?, ?, ?)').run(username, role, hash, secret, now.toISOString());
    return { secret, uri: otpauthUri(issuer, username, secret) };
  }

  removeUser(username: string): void {
    const r = this.row(username);
    if (!r) throw new NotFoundError(`no existe el usuario ${username}`);
    this.db.prepare('DELETE FROM users WHERE id = ?').run(r.id);
  }

  /** TOTP nuevo (por ejemplo, si perdió el celular). Cierra sus sesiones. */
  resetTotp(username: string, issuer = 'Hangar'): { secret: string; uri: string } {
    const r = this.row(username);
    if (!r) throw new NotFoundError(`no existe el usuario ${username}`);
    const secret = newTotpSecret();
    this.db.prepare('UPDATE users SET totp_secret = ?, totp_confirmed = 0, totp_last = -1, failures = 0, locked_until = NULL WHERE id = ?').run(secret, r.id);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(r.id);
    return { secret, uri: otpauthUri(issuer, username, secret) };
  }

  /** Cambia el rol. Las sesiones abiertas toman el rol nuevo en la siguiente petición. */
  setRole(username: string, role: PanelRole): void {
    if (!ROLES.includes(role)) throw new InvalidInputError(`rol inválido: "${role}" (lector, operador o admin)`);
    const r = this.row(username);
    if (!r) throw new NotFoundError(`no existe el usuario ${username}`);
    this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, r.id);
  }

  async setPassword(username: string, password: string): Promise<void> {
    const r = this.row(username);
    if (!r) throw new NotFoundError(`no existe el usuario ${username}`);
    this.db.prepare('UPDATE users SET pass_hash = ?, failures = 0, locked_until = NULL WHERE id = ?').run(await hashPanelPassword(password), r.id);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(r.id);
  }

  // -------------------------------------------------------------------------- eventos

  event(now: Date, username: string, ip: string, event: string, detail?: string): void {
    this.db.prepare('INSERT INTO events (ts, username, ip, event, detail) VALUES (?, ?, ?, ?, ?)').run(now.toISOString(), username.slice(0, 64), ip.slice(0, 64), event, detail ?? null);
  }

  events(limit = 200): PanelEvent[] {
    const rows = this.db.prepare('SELECT ts, username, ip, event, detail FROM events ORDER BY id DESC LIMIT ?').all(Math.min(limit, 1000)) as unknown as (PanelEvent & { detail: string | null })[];
    return rows.map((r) => ({ ts: r.ts, username: r.username, ip: r.ip, event: r.event, ...(r.detail ? { detail: r.detail } : {}) }));
  }

  // -------------------------------------------------------------------------- login

  private locked(r: UserRow, now: Date): boolean {
    return Boolean(r.locked_until && new Date(r.locked_until) > now);
  }

  private fail(r: UserRow | undefined, now: Date): void {
    if (!r) return;
    const failures = r.failures + 1;
    const lock = failures >= PANEL_LIMITS.maxFailures ? minutes(now, PANEL_LIMITS.lockMinutes).toISOString() : null;
    this.db.prepare('UPDATE users SET failures = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : failures, lock, r.id);
  }

  /**
   * Paso 1: usuario y contraseña. Devuelve un token de un solo uso para el paso del código.
   * El mensaje de error es el mismo si el usuario no existe, la contraseña no coincide o está bloqueado.
   */
  async startLogin(username: string, password: string, ip: string, now: Date): Promise<{ pending: string }> {
    const r = PANEL_USER.test(username) ? this.row(username) : undefined;
    const ok = await verifyPanelPassword(password, r?.pass_hash);
    if (!r || !ok || this.locked(r, now)) {
      if (r && this.locked(r, now)) this.event(now, username, ip, 'login-bloqueado');
      else {
        this.fail(r, now);
        this.event(now, username, ip, 'login-fallido', 'contraseña');
      }
      throw new ForbiddenError('usuario o contraseña incorrectos, o cuenta bloqueada por 15 minutos');
    }
    const pending = token();
    this.db.prepare('INSERT INTO sessions (id_hash, user_id, kind, csrf, ip, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)').run(sha256(pending), r.id, 'pending', token(), ip, now.toISOString(), now.toISOString());
    // El login nunca entrega el secreto TOTP: lo ve solo quien crea el usuario (terminal o un admin del panel, D-114).
    return { pending };
  }

  /** Paso 2: código TOTP. Devuelve la sesión (token para la cookie y token CSRF). */
  completeLogin(pending: string, code: string, ip: string, now: Date): { token: string; csrf: string; session: Session } {
    const p = this.db.prepare("SELECT u.username, s.created_at AS pending_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.kind = 'pending'").get(sha256(pending)) as
      | { username: string; pending_at: string }
      | undefined;
    this.db.prepare("DELETE FROM sessions WHERE id_hash = ? AND kind = 'pending'").run(sha256(pending));
    const expired = !p || minutes(new Date(p.pending_at), PANEL_LIMITS.pendingMinutes) < now;
    const r = p ? this.row(p.username) : undefined;
    const counter = r && !expired && !this.locked(r, now) ? verifyTotp(r.totp_secret, code, now, r.totp_last) : undefined;
    if (!r || counter === undefined) {
      this.fail(r, now);
      if (r) this.event(now, r.username, ip, 'login-fallido', expired ? 'paso vencido' : 'código');
      throw new ForbiddenError('código incorrecto o vencido: vuelve a ingresar');
    }
    this.db.prepare('UPDATE users SET totp_last = ?, totp_confirmed = 1, failures = 0, locked_until = NULL, last_login = ? WHERE id = ?').run(counter, now.toISOString(), r.id);
    const t = token();
    const csrf = token();
    this.db.prepare('INSERT INTO sessions (id_hash, user_id, kind, csrf, ip, created_at, last_seen, reauth_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(sha256(t), r.id, 'session', csrf, ip, now.toISOString(), now.toISOString(), null);
    this.event(now, r.username, ip, 'login');
    return { token: t, csrf, session: { username: r.username, role: r.role, csrf, createdAt: now.toISOString() } };
  }

  /** Sesión válida (y la renueva) o undefined si no existe o venció. */
  session(t: string | undefined, now: Date): Session | undefined {
    if (!t) return undefined;
    const s = this.db.prepare("SELECT s.csrf, s.created_at, s.last_seen, s.reauth_at, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.kind = 'session'").get(sha256(t)) as
      | { csrf: string; created_at: string; last_seen: string; reauth_at: string | null; username: string; role: PanelRole }
      | undefined;
    if (!s) return undefined;
    const idle = minutes(new Date(s.last_seen), PANEL_LIMITS.idleMinutes) < now;
    const old = new Date(new Date(s.created_at).getTime() + PANEL_LIMITS.maxHours * 3_600_000) < now;
    if (idle || old) {
      this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(t));
      return undefined;
    }
    this.db.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(now.toISOString(), sha256(t));
    return { username: s.username, role: s.role, csrf: s.csrf, createdAt: s.created_at, ...(s.reauth_at ? { reauthAt: s.reauth_at } : {}) };
  }

  /** Compara el token CSRF en tiempo constante. */
  static csrfMatches(session: Session, header: string | undefined): boolean {
    if (!header) return false;
    const a = Buffer.from(session.csrf);
    const b = Buffer.from(header);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /**
   * Reautenticación con el código TOTP para acciones sensibles. El login no cuenta: la acción
   * pide el código de nuevo (plan 2.1, capa 7). Vale por PANEL_LIMITS.reauthMinutes.
   */
  reauth(t: string, code: string, ip: string, now: Date): boolean {
    const s = this.session(t, now);
    const r = s ? this.row(s.username) : undefined;
    const counter = r ? verifyTotp(r.totp_secret, code, now, r.totp_last) : undefined;
    if (!r || counter === undefined) {
      if (r) {
        this.fail(r, now);
        this.event(now, r.username, ip, 'reauth-fallida');
      }
      return false;
    }
    this.db.prepare('UPDATE users SET totp_last = ?, failures = 0 WHERE id = ?').run(counter, r.id);
    this.db.prepare('UPDATE sessions SET reauth_at = ? WHERE id_hash = ?').run(now.toISOString(), sha256(t));
    this.event(now, r.username, ip, 'reauth');
    return true;
  }

  static recentlyReauthenticated(session: Session, now: Date): boolean {
    return Boolean(session.reauthAt && minutes(new Date(session.reauthAt), PANEL_LIMITS.reauthMinutes) >= now);
  }

  logout(t: string | undefined, ip: string, now: Date): void {
    if (!t) return;
    const s = this.session(t, now);
    this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(t));
    if (s) this.event(now, s.username, ip, 'logout');
  }

  /** Borra sesiones vencidas y eventos de más de un año. */
  prune(now: Date): void {
    this.db.prepare("DELETE FROM sessions WHERE kind = 'pending' AND created_at < ?").run(minutes(now, -PANEL_LIMITS.pendingMinutes).toISOString());
    this.db.prepare("DELETE FROM sessions WHERE kind = 'session' AND (last_seen < ? OR created_at < ?)").run(minutes(now, -PANEL_LIMITS.idleMinutes).toISOString(), minutes(now, -PANEL_LIMITS.maxHours * 60).toISOString());
    this.db.prepare('DELETE FROM events WHERE ts < ?').run(minutes(now, -365 * 24 * 60).toISOString());
  }
}

/** Usuario del sistema con el que corre panel-api (plan 2.1). */

/**
 * Abre /var/lib/hangar/panel/panel.db. Si lo abre root (hangar panel user …) y existe el usuario
 * `panel`, deja la carpeta (700), la base y sus archivos auxiliares (600) a su nombre para que
 * panel-api la use. La carpeta propia evita que panel necesite escribir en /var/lib/hangar (D-070).
 */
export async function openPanelStore(sys: Sys): Promise<PanelStore> {
  const store = new PanelStore(sys.paths.panelDb);
  if (sys.isRoot && !sys.dryRun) {
    const uid = await lookupUid(sys, PANEL_SYSTEM_USER);
    const gid = await lookupGid(sys, PANEL_SYSTEM_USER);
    if (uid !== undefined && gid !== undefined) {
      for (const f of [path.dirname(sys.paths.panelDb), sys.paths.panelDb, `${sys.paths.panelDb}-wal`, `${sys.paths.panelDb}-shm`]) {
        await chown(f, uid, gid).catch(() => undefined);
      }
    }
  }
  return store;
}
