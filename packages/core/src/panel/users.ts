/**
 * Usuarios del panel desde la web (D-114): un admin los ve, crea, cambia de rol, les da una
 * contraseña o un 2FA nuevos y los quita. Cada cambio queda en los eventos de acceso.
 *
 * Reglas: nadie cambia su propio rol, su 2FA ni se quita a sí mismo desde la web (para eso está
 * `sudo hangar panel user`), y siempre queda al menos un admin.
 */
import { ForbiddenError, InvalidInputError, NotFoundError } from '../errors';
import { PANEL_USER, ROLES, type PanelRole, type PanelStore, type PanelUser } from './store';

export interface PanelUserActor {
  username: string;
  ip: string;
}

export interface PanelUserRow extends PanelUser {
  /** Es quien está mirando. */
  me: boolean;
  /** Bloqueado ahora por intentos fallidos. */
  locked: boolean;
}

export interface NewTotp {
  username: string;
  secret: string;
  uri: string;
}

function assertUser(username: string): void {
  if (!PANEL_USER.test(username)) throw new InvalidInputError(`usuario inválido: "${username}" (minúsculas, números, punto, guion; 2 a 32)`);
}

function assertRole(role: string): asserts role is PanelRole {
  if (!(ROLES as readonly string[]).includes(role)) throw new InvalidInputError(`rol inválido: "${role}" (lector, operador o admin)`);
}

function find(store: PanelStore, username: string): PanelUser {
  assertUser(username);
  const u = store.listUsers().find((x) => x.username === username);
  if (!u) throw new NotFoundError(`no existe el usuario ${username}`);
  return u;
}

function notSelf(actor: PanelUserActor, username: string, what: string): void {
  if (actor.username === username) throw new ForbiddenError(`no puedes ${what} tu propio usuario desde el panel: usa sudo hangar panel user en el servidor`);
}

function keepsAnAdmin(store: PanelStore, username: string): void {
  const admins = store.listUsers().filter((u) => u.role === 'admin');
  if (admins.length === 1 && admins[0]!.username === username) throw new ForbiddenError(`${username} es el único admin: crea otro admin antes`);
}

export function listPanelUsers(store: PanelStore, actor: PanelUserActor, now: Date): PanelUserRow[] {
  return store.listUsers().map((u) => ({ ...u, me: u.username === actor.username, locked: Boolean(u.locked_until && new Date(u.locked_until) > now) }));
}

export async function addPanelUser(store: PanelStore, actor: PanelUserActor, username: string, role: string, password: string, now: Date): Promise<NewTotp> {
  assertUser(username);
  assertRole(role);
  const t = await store.addUser(username, role, password, now);
  store.event(now, actor.username, actor.ip, 'usuario-creado', `${username} (${role})`);
  return { username, ...t };
}

export function setPanelUserRole(store: PanelStore, actor: PanelUserActor, username: string, role: string, now: Date): void {
  assertRole(role);
  const u = find(store, username);
  notSelf(actor, username, 'cambiar el rol de');
  if (u.role === role) return;
  if (u.role === 'admin') keepsAnAdmin(store, username);
  store.setRole(username, role);
  store.event(now, actor.username, actor.ip, 'usuario-rol', `${username}: ${u.role} → ${role}`);
}

export async function setPanelUserPassword(store: PanelStore, actor: PanelUserActor, username: string, password: string, now: Date): Promise<void> {
  find(store, username);
  await store.setPassword(username, password);
  store.event(now, actor.username, actor.ip, 'usuario-contrasena', username);
}

export function resetPanelUserTotp(store: PanelStore, actor: PanelUserActor, username: string, now: Date): NewTotp {
  find(store, username);
  notSelf(actor, username, 'cambiar el 2FA de');
  const t = store.resetTotp(username);
  store.event(now, actor.username, actor.ip, 'usuario-2fa', username);
  return { username, ...t };
}

export function removePanelUser(store: PanelStore, actor: PanelUserActor, username: string, now: Date): void {
  find(store, username);
  notSelf(actor, username, 'quitar');
  keepsAnAdmin(store, username);
  store.removeUser(username);
  store.event(now, actor.username, actor.ip, 'usuario-quitado', username);
}
