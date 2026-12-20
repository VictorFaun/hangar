/**
 * ci-gate: comando forzado de las llaves de deploy (especificación 5). Solo parsea la entrada
 * y llama a core. Corre como `hangar-apps` (sudo -u hangar-apps desde authorized_keys).
 */
import { createSys, errorMessage, gateCode, GateExit, parseGateKey, runGate, type GateKey } from '@hangar/core';

async function main(): Promise<number> {
  let key: GateKey;
  try {
    key = parseGateKey(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`error: ${errorMessage(err)}\n`);
    return GateExit.INVALID;
  }
  const out = (s: string) => process.stdout.write(s);
  // ci-gate siempre usa las rutas reales: HANGAR_ROOT se ignora (D-012).
  const sys = createSys({
    origin: 'ci',
    actor: key.app ? `github:${key.scope}:${key.app}` : `github:${key.scope}`,
    log: {
      step: (m) => out(`→ ${m}\n`),
      info: (m) => out(`${m}\n`),
      warn: (m) => out(`aviso: ${m}\n`),
      debug: () => {},
    },
  });
  // SSH deja como directorio actual el home de deploy, que apps no puede abrir, y los comandos
  // que se lanzan sin cwd fallarían al arrancar (por ejemplo mysql en las migraciones).
  try {
    process.chdir(sys.paths.appsHome);
  } catch {
    process.chdir('/');
  }
  try {
    return await runGate(sys, key, process.env.SSH_ORIGINAL_COMMAND, { stdin: process.stdin, write: out });
  } catch (err) {
    process.stderr.write(`error: ${errorMessage(err)}\n`);
    return gateCode(err);
  }
}

process.exitCode = await main();
