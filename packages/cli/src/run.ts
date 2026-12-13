import { errorMessage, HangarError } from '@hangar/core';

/**
 * Envuelve una acción de commander: traduce errores a mensajes en español y fija el código de salida.
 * La acción devuelve el código de salida (0 por defecto).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function action<A extends any[]>(fn: (...args: A) => Promise<number | void>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      const code = await fn(...args);
      process.exitCode = typeof code === 'number' ? code : 0;
    } catch (err) {
      if (err instanceof HangarError) {
        process.stderr.write(`error: ${err.message}\n`);
        process.exitCode = err.exitCode;
      } else {
        process.stderr.write(`error inesperado: ${errorMessage(err)}\n`);
        if (process.env.HANGAR_DEBUG && err instanceof Error) process.stderr.write(`${err.stack}\n`);
        process.exitCode = 1;
      }
    }
  };
}
