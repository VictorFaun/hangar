import type { Command } from 'commander';
import { basicAuthList, basicAuthRemove, basicAuthSet, InvalidInputError, loadConfig, parseEnvRef } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { askHidden, isInteractive } from '../prompt';
import { action } from '../run';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

export function registerBasicAuthCommands(program: Command): void {
  const ba = program.command('basic-auth').description('Usuarios de basic_auth de un entorno');
  ba.command('set')
    .argument('<ref>', '<app>@<entorno>')
    .argument('<usuario>')
    .option('--password-stdin', 'lee la contraseña de la entrada estándar')
    .option('--generate', 'genera una contraseña aleatoria y la muestra una vez')
    .description('Agrega un usuario o cambia su contraseña')
    .action(
      action(async (refText: string, user: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<GlobalOptions & { passwordStdin?: boolean; generate?: boolean }>();
        const { sys, out } = cliSys(g);
        let password: string | undefined;
        if (g.passwordStdin) password = await readStdin();
        else if (!g.generate) {
          if (!isInteractive()) throw new InvalidInputError('sin terminal usa --password-stdin o --generate');
          password = await askHidden('Contraseña: ');
          if ((await askHidden('Repítela: ')) !== password) throw new InvalidInputError('las contraseñas no coinciden');
        }
        const r = await basicAuthSet(sys, await loadConfig(sys.paths), parseEnvRef(refText), user, password);
        out.result(r, () => `Usuario ${r.user} guardado en ${r.refs.join(', ')}.${r.generated ? `\nContraseña (se muestra solo esta vez): ${r.generated}` : ''}`);
        return 0;
      }),
    );
  ba.command('remove')
    .argument('<ref>', '<app>@<entorno>')
    .argument('<usuario>')
    .description('Quita un usuario')
    .action(
      action(async (refText: string, user: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await basicAuthRemove(sys, await loadConfig(sys.paths), parseEnvRef(refText), user);
        out.result(r, () => `Usuario ${r.user} quitado de ${r.refs.join(', ')}.`);
        return 0;
      }),
    );
  ba.command('list')
    .argument('<ref>', '<app>@<entorno>')
    .description('Lista los usuarios')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await basicAuthList(sys, await loadConfig(sys.paths), parseEnvRef(refText));
        out.result(r, () => r.map((x) => `${x.ref}${x.enabled ? '' : ' (basic_auth desactivado)'}: ${x.users.join(', ') || 'sin usuarios'}`).join('\n'));
        return 0;
      }),
    );
}
