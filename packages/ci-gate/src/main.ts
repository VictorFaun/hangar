/**
 * ci-gate: comando forzado de las llaves de deploy (especificación 5). Solo parsea la entrada
 * y llama a core. Corre como `apps` (sudo -u apps desde authorized_keys).
 */
import { createSys, errorMessage, gateCode, GateExit, parseScope, runGate } from '@hangar/core';

async function main(): Promise<number> {
  let scope;
  try {
    scope = parseScope(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`error: ${errorMessage(err)}\n`);
    return GateExit.INVALID;
  }
  const out = (s: string) => process.stdout.write(s);
  // ci-gate siempre usa las rutas reales: HANGAR_ROOT se ignora (D-012).
  const sys = createSys({
    origin: 'ci',
    actor: `github:${scope}`,
    log: {
      step: (m) => out(`→ ${m}\n`),
      info: (m) => out(`${m}\n`),
      warn: (m) => out(`aviso: ${m}\n`),
      debug: () => {},
    },
  });
  try {
    return await runGate(sys, scope, process.env.SSH_ORIGINAL_COMMAND, { stdin: process.stdin, write: out });
  } catch (err) {
    process.stderr.write(`error: ${errorMessage(err)}\n`);
    return gateCode(err);
  }
}

process.exitCode = await main();
