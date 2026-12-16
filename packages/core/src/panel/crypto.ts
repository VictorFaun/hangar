/**
 * Contraseñas (argon2id) y códigos TOTP (RFC 6238) del panel, con lo que trae Node 26:
 * sin módulos nativos, así el panel se empaqueta en un solo archivo como el resto de hangar.
 */
import { argon2, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { InvalidInputError } from '../errors';

// ---------------------------------------------------------------------------- contraseñas

/** Parámetros mínimos recomendados por OWASP para argon2id (19 MiB, 2 pasadas). */
const ARGON = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;

export const PASSWORD_MIN = 12;

export function assertPasswordPolicy(password: string): void {
  if (password.length < PASSWORD_MIN) throw new InvalidInputError(`la contraseña debe tener al menos ${PASSWORD_MIN} caracteres`);
  if (password.length > 256) throw new InvalidInputError('la contraseña es demasiado larga (máximo 256 caracteres)');
  if (/[\r\n]/.test(password)) throw new InvalidInputError('la contraseña no puede tener saltos de línea');
}

function argon(message: string, nonce: Buffer, p: { memory: number; passes: number; parallelism: number; tagLength: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message, nonce, ...p }, (err, key) => (err ? reject(err) : resolve(Buffer.from(key))));
  });
}

/** Hash en formato PHC: $argon2id$v=19$m=…,t=…,p=…$<sal>$<hash> (base64 sin relleno). */
export async function hashPanelPassword(password: string): Promise<string> {
  assertPasswordPolicy(password);
  const salt = randomBytes(16);
  const hash = await argon(password, salt, ARGON);
  const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b64(salt)}$${b64(hash)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** Hash fijo para comparar cuando el usuario no existe (mismo tiempo de respuesta). */
const DUMMY = '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$7m1P2Jz0lO6c6r7m3v7S2q3m9kq3T8m5X2Yq8f1o2bA';

export async function verifyPanelPassword(password: string, encoded: string | undefined): Promise<boolean> {
  const m = PHC.exec(encoded ?? DUMMY) ?? PHC.exec(DUMMY)!;
  const expected = Buffer.from(m[5]!, 'base64');
  const params = { memory: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]), tagLength: expected.length };
  if (params.memory > 1_048_576 || params.passes > 20 || params.parallelism > 16 || params.tagLength < 16) return false;
  const actual = await argon(password.slice(0, 256), Buffer.from(m[4]!, 'base64'), params);
  return encoded !== undefined && actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------------------- TOTP

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new InvalidInputError('secreto TOTP inválido');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Secreto nuevo de 160 bits, en base32. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export const TOTP_STEP = 30;

/** Código de 6 dígitos para un contador (HOTP, RFC 4226). */
export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  const bin = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 1_000_000).padStart(6, '0');
}

export function totpCounter(now: Date): number {
  return Math.floor(now.getTime() / 1000 / TOTP_STEP);
}

/**
 * Verifica un código aceptando un paso antes o después (reloj desfasado). Devuelve el contador
 * usado, para rechazar que el mismo código se use dos veces, o undefined si no vale.
 */
export function verifyTotp(secretB32: string, code: string, now: Date, lastCounter = -1): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const secret = base32Decode(secretB32);
  const base = totpCounter(now);
  for (const c of [base - 1, base, base + 1]) {
    if (c <= lastCounter) continue;
    const expected = Buffer.from(hotp(secret, c));
    if (timingSafeEqual(expected, Buffer.from(code))) return c;
  }
  return undefined;
}

/** URI para la app de autenticación (se muestra como QR). */
export function otpauthUri(issuer: string, account: string, secretB32: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP}`;
}
