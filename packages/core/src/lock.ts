/** Candado por unidad y entorno: dos deploys del mismo entorno nunca corren a la vez. */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { LockedError } from './errors';
import type { Sys } from './sys';

export const LOCK_WAIT_MS = 10 * 60_000;

/**
 * Ejecuta `fn` con el candado del entorno. Espera hasta `waitMs` (10 minutos por defecto)
 * y si sigue ocupado lanza LockedError (código 7 en ci-gate). En --dry-run no toma candado.
 */
/**
 * Candados que tiene la cadena de llamadas actual: withEnvLock es reentrante dentro de una misma
 * operación (project merge aplica dentro del candado), pero dos operaciones concurrentes se esperan.
 */
const held = new AsyncLocalStorage<ReadonlySet<string>>();

export async function withEnvLock<T>(sys: Sys, vhost: string, fn: () => Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> {
  if (sys.dryRun) return fn();
  const file = path.join(sys.paths.locksDir, `${vhost}.lock`);
  if (held.getStore()?.has(file)) return fn();
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, '', { flag: 'a', mode: 0o660 });
  } catch {
    // otro proceso lo creó con otro dueño: basta con que exista
  }
  const deadline = Date.now() + waitMs;
  let release: (() => Promise<void>) | undefined;
  let announced = false;
  while (!release) {
    try {
      release = await lockfile.lock(file, { stale: 120_000, update: 30_000, realpath: false });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
      if (Date.now() >= deadline) throw new LockedError(`el entorno ${vhost} está bloqueado por otro deploy hace más de ${Math.round(waitMs / 60_000)} minutos`);
      if (!announced) {
        sys.log.info(`Esperando a que termine otra operación sobre ${vhost}…`);
        announced = true;
      }
      await sys.sleep(Math.min(2000, Math.max(50, deadline - Date.now())));
    }
  }
  try {
    return await held.run(new Set([...(held.getStore() ?? []), file]), fn);
  } finally {
    await release();
  }
}
