/**
 * Secretos del servidor que se pueden cargar con `hangar secret` o desde el panel (D-108):
 * solo los de esta lista. Los valores nunca salen: `list` dice si cada uno está cargado.
 * Los demás secretos de /etc/hangar/secrets (llaves, rclone.conf…) siguen siendo solo del
 * instalador y de sus comandos.
 */
import { audited } from './audit';
import { InvalidInputError } from './errors';
import { readText, remove, writeFile } from './fsx';
import { readDoctorMemory, writeDoctorMemory } from './doctor';
import type { Sys } from './sys';

export const SERVER_SECRETS = {
  'github.token': 'Token de GitHub de solo lectura para buscar versiones de hangar en un repo privado',
  'smtp.password': 'Contraseña SMTP para las alertas por email',
  'telegram.token': 'Token del bot de Telegram para las alertas',
} as const;

export type ServerSecret = keyof typeof SERVER_SECRETS;

export interface SecretInfo {
  name: ServerSecret;
  set: boolean;
  note: string;
}

export interface SecretChange {
  name: ServerSecret;
  changed: boolean;
}

export const SECRET_MAX = 4096;

export function assertServerSecret(name: string): asserts name is ServerSecret {
  if (!Object.hasOwn(SERVER_SECRETS, name)) throw new InvalidInputError(`secreto desconocido: "${name}" (se pueden cargar: ${Object.keys(SERVER_SECRETS).join(', ')})`);
}

/** Valor de una sola línea: se quita el salto final que deja `echo` o el portapapeles. */
export function cleanSecretValue(raw: string): string {
  const value = raw.replace(/\r?\n$/, '');
  if (value.trim() === '') throw new InvalidInputError('el valor está vacío');
  if (/[\r\n\0]/.test(value)) throw new InvalidInputError('el valor debe ser una sola línea');
  if (value.length > SECRET_MAX) throw new InvalidInputError(`el valor no puede pasar de ${SECRET_MAX} caracteres`);
  return value;
}

export async function listSecrets(sys: Sys): Promise<SecretInfo[]> {
  const out: SecretInfo[] = [];
  for (const [name, note] of Object.entries(SERVER_SECRETS) as [ServerSecret, string][]) {
    const v = (await readText(sys.paths.secretFile(name)))?.trim();
    out.push({ name, set: Boolean(v), note });
  }
  return out;
}

/** Cambiar el token de GitHub vuelve a consultar la última versión en el próximo doctor. */
async function forgetVersionCheck(sys: Sys, name: ServerSecret): Promise<void> {
  if (name !== 'github.token' || sys.dryRun) return;
  const memory = await readDoctorMemory(sys);
  if (!memory.version_check && !memory.version_error) return;
  delete memory.version_check;
  delete memory.version_error;
  await writeDoctorMemory(sys, memory);
}

export async function setSecret(sys: Sys, name: string, raw: string): Promise<SecretChange> {
  assertServerSecret(name);
  const value = cleanSecretValue(raw);
  return audited(sys, 'secret set', { name }, async () => {
    const changed = await writeFile(sys, sys.paths.secretFile(name), `${value}\n`, { mode: 0o600, secret: true });
    if (changed) await forgetVersionCheck(sys, name);
    return { name, changed };
  });
}

export async function unsetSecret(sys: Sys, name: string): Promise<SecretChange> {
  assertServerSecret(name);
  return audited(sys, 'secret unset', { name }, async () => {
    const changed = await remove(sys, sys.paths.secretFile(name), { detail: 'secreto' });
    if (changed) await forgetVersionCheck(sys, name);
    return { name, changed };
  });
}
