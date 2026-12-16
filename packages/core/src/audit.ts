/**
 * audit.log: una línea JSON por acción que cambia algo (especificación 11).
 * Nunca incluye secretos: quien llama pasa los argumentos ya saneados.
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { Sys } from './sys';

export interface AuditEntry {
  ts: string;
  origin: string;
  user: string;
  command: string;
  args: Record<string, unknown>;
  result: 'ok' | 'error' | 'reverted';
  error?: string;
  ip?: string;
}

const SECRET_KEY = /pass|secret|token|key|pwd/i;

/** Quita valores que parezcan secretos de los argumentos. */
export function sanitizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined) continue;
    out[k] = SECRET_KEY.test(k) && typeof v === 'string' ? '***' : v;
  }
  return out;
}

export async function audit(sys: Sys, command: string, args: Record<string, unknown>, result: AuditEntry['result'], error?: string): Promise<void> {
  if (sys.dryRun) return;
  const entry: AuditEntry = {
    ts: sys.now().toISOString(),
    origin: sys.origin,
    user: sys.actor,
    command,
    args: sanitizeArgs(args),
    result,
    ...(error ? { error: error.slice(0, 500) } : {}),
    ...(sys.ip ? { ip: sys.ip } : {}),
  };
  try {
    await fs.mkdir(path.dirname(sys.paths.auditLog), { recursive: true });
    await fs.appendFile(sys.paths.auditLog, `${JSON.stringify(entry)}\n`, { mode: 0o660 });
  } catch (err) {
    sys.log.warn(`no se pudo escribir en audit.log: ${(err as Error).message}`);
  }
}

/** Ejecuta una acción y la deja en audit.log con su resultado. */
export async function audited<T>(sys: Sys, command: string, args: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  try {
    const r = await fn();
    await audit(sys, command, args, 'ok');
    return r;
  } catch (err) {
    const reverted = (err as { exitCode?: number }).exitCode === 5;
    await audit(sys, command, args, reverted ? 'reverted' : 'error', (err as Error).message);
    throw err;
  }
}

export async function readAudit(sys: Sys, filter: { limit?: number; command?: string; user?: string } = {}): Promise<AuditEntry[]> {
  const text = await fs.readFile(sys.paths.auditLog, 'utf8').catch(() => '');
  const entries = text
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as AuditEntry];
      } catch {
        return [];
      }
    })
    .filter((e) => (!filter.command || e.command === filter.command) && (!filter.user || e.user === filter.user));
  return entries.slice(-(filter.limit ?? 100));
}
