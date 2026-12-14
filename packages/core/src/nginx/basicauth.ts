/**
 * Usuarios de basic_auth por entorno (especificación 7): /etc/hangar/secrets/htpasswd/<vhost>,
 * root:www-data 640. Las contraseñas se guardan con SHA-512 crypt (`openssl passwd -6`), que
 * Nginx verifica con crypt(3). Nginx lee el archivo en cada petición: no hace falta recargar.
 */
import path from 'node:path';
import { audited } from '../audit';
import { findUnits, type ConfigModel } from '../config/load';
import type { ResolvedEnv } from '../config/types';
import { HangarError, InvalidInputError, NotFoundError } from '../errors';
import { ensureDir, readText, writeFile } from '../fsx';
import type { Ref } from '../naming';
import { query, type Sys } from '../sys';
import { randomPassword } from '../vars';

export const HTPASSWD_USER = /^[A-Za-z0-9._-]{1,64}$/;

/** Entornos con vhost propio (las APIs montadas bajo una web comparten el archivo de la web). */
function units(model: ConfigModel, ref: Ref & { env: string }): ResolvedEnv[] {
  return findUnits(model, ref).filter((u) => u.domain);
}

function usesBasicAuth(u: ResolvedEnv): boolean {
  return u.nginx.basic_auth || Object.values(u.nginx.locations).some((l) => l.basic_auth === true);
}

export async function hashPassword(sys: Sys, password: string): Promise<string> {
  if (password.length < 8) throw new InvalidInputError('la contraseña debe tener al menos 8 caracteres');
  if (/[\r\n]/.test(password)) throw new InvalidInputError('la contraseña no puede tener saltos de línea');
  // query: no cambia nada del sistema; la contraseña va por stdin, nunca en los argumentos.
  const r = await query(sys, 'openssl', ['passwd', '-6', '-stdin'], { input: `${password}\n` });
  const hash = r.stdout.trim();
  if (r.exitCode !== 0 || !hash.startsWith('$6$')) throw new HangarError(`no se pudo calcular el hash de la contraseña: ${r.stderr.trim()}`);
  return hash;
}

async function readUsers(sys: Sys, vhost: string): Promise<Map<string, string>> {
  const text = (await readText(sys.paths.htpasswdFile(vhost))) ?? '';
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out.set(line.slice(0, i), line.slice(i + 1));
  }
  return out;
}

async function writeUsers(sys: Sys, vhost: string, users: Map<string, string>): Promise<boolean> {
  const file = sys.paths.htpasswdFile(vhost);
  await ensureDir(sys, path.dirname(file), { mode: 0o750, owner: 'root', group: 'www-data' });
  const text = [...users.entries()].map(([u, h]) => `${u}:${h}`).join('\n') + (users.size ? '\n' : '');
  return writeFile(sys, file, text, { mode: 0o640, owner: 'root', group: 'www-data', secret: true });
}

export interface BasicAuthResult {
  refs: string[];
  user: string;
  /** Contraseña generada (solo si no se indicó una). Se muestra una sola vez. */
  generated?: string;
}

/** `hangar basic-auth set <ref>@<env> <usuario>`: agrega o cambia un usuario. */
export async function basicAuthSet(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, user: string, password?: string): Promise<BasicAuthResult> {
  if (!HTPASSWD_USER.test(user)) throw new InvalidInputError(`usuario inválido: "${user}"`);
  const list = units(model, ref);
  if (list.length === 0) throw new NotFoundError(`${ref.app}@${ref.env} no tiene vhost propio`);
  for (const u of list) if (!usesBasicAuth(u)) sys.log.warn(`${u.ref} no tiene basic_auth: true; el usuario queda guardado pero no se pide`);
  const generated = password === undefined ? randomPassword(20) : undefined;
  const hash = await hashPassword(sys, password ?? generated!);
  return audited(sys, 'basic-auth set', { ref: `${ref.app}@${ref.env}`, user }, async () => {
    for (const u of list) {
      const users = await readUsers(sys, u.vhost);
      users.set(user, hash);
      await writeUsers(sys, u.vhost, users);
    }
    return { refs: list.map((u) => u.ref), user, ...(generated ? { generated } : {}) };
  });
}

export async function basicAuthRemove(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, user: string): Promise<BasicAuthResult> {
  if (!HTPASSWD_USER.test(user)) throw new InvalidInputError(`usuario inválido: "${user}"`);
  const list = units(model, ref);
  return audited(sys, 'basic-auth remove', { ref: `${ref.app}@${ref.env}`, user }, async () => {
    let found = false;
    for (const u of list) {
      const users = await readUsers(sys, u.vhost);
      if (users.delete(user)) found = true;
      await writeUsers(sys, u.vhost, users);
    }
    if (!found) throw new NotFoundError(`no existe el usuario ${user} en ${ref.app}@${ref.env}`);
    return { refs: list.map((u) => u.ref), user };
  });
}

export async function basicAuthList(sys: Sys, model: ConfigModel, ref: Ref & { env: string }): Promise<{ ref: string; users: string[]; enabled: boolean }[]> {
  return Promise.all(units(model, ref).map(async (u) => ({ ref: u.ref, users: [...(await readUsers(sys, u.vhost)).keys()], enabled: usesBasicAuth(u) })));
}
