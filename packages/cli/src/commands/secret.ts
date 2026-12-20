import type { Command } from 'commander';
import { InvalidInputError, listSecrets, SERVER_SECRETS, setSecret, unsetSecret } from '@hangar/core';
import { cliSys, readStdin, type GlobalOptions } from '../context';
import { askHidden, isInteractive } from '../prompt';
import { action } from '../run';

type DryRun = GlobalOptions & { dryRun?: boolean };
const names = Object.keys(SERVER_SECRETS).join(', ');

export function registerSecretCommands(program: Command): void {
  const secret = program.command('secret').description(`Secretos del servidor que se cargan a mano (${names})`);

  secret
    .command('list')
    .description('Muestra cuáles están cargados (nunca los valores)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await listSecrets(sys);
        out.result(r, () =>
          out.table(
            r.map((s) => ({ ...s, state: s.set ? 'cargado' : '—' })),
            [
              { key: 'name', label: 'SECRETO' },
              { key: 'state', label: 'ESTADO' },
              { key: 'note', label: 'PARA QUÉ' },
            ],
          ),
        );
        return 0;
      }),
    );

  secret
    .command('set')
    .argument('<nombre>', names)
    .option('--stdin', 'lee el valor de la entrada estándar')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Guarda un secreto en /etc/hangar/secrets (permisos 600). Sin --stdin lo pide sin mostrarlo')
    .action(
      action(async (name: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { stdin?: boolean }>();
        const { sys, out } = cliSys(g);
        let value: string;
        if (g.stdin) value = await readStdin();
        else if (isInteractive()) value = await askHidden(`Valor de ${name}: `);
        else throw new InvalidInputError('usa --stdin para pasar el valor (nunca como argumento)');
        const r = await setSecret(sys, name, value);
        out.result(r, () => (r.changed ? `Guardado: ${r.name}.` : 'Sin cambios.'));
        return 0;
      }),
    );

  secret
    .command('unset')
    .argument('<nombre>', names)
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Borra un secreto')
    .action(
      action(async (name: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<DryRun>());
        const r = await unsetSecret(sys, name);
        out.result(r, () => (r.changed ? `Borrado: ${r.name}.` : 'No estaba cargado.'));
        return 0;
      }),
    );
}
