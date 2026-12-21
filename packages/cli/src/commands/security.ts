import type { Command } from 'commander';
import { applySecurity, ForbiddenError, listSecurity, loadConfig, MEASURES, setSecurity, type SecurityChange } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { confirm, isInteractive } from '../prompt';
import { action } from '../run';

type DryRun = GlobalOptions & { dryRun?: boolean };
const LABEL = { default: 'sin elegir', on: 'activada por ti', off: 'apagada por ti' } as const;

function summary(pending: number): string {
  const head = '\n\nhangar no activa ninguna medida si no se lo pides.';
  const tail = ' Antes de cambiar una, mira lo que haría con --check.';
  return pending === 0 ? `${head}${tail}` : `${head} Se recomienda activar ${pending === 1 ? 'la que falta' : `las ${pending} que faltan`}.${tail}`;
}

function describeChange(r: SecurityChange): string {
  const lines = [...r.actions.map((a) => `- ${a}`)];
  if (r.warnings.length > 0) lines.push('', 'Ten en cuenta:', ...r.warnings.map((w) => `! ${w}`));
  if (r.blocked) lines.push('', `No se puede: ${r.blocked}`);
  return lines.join('\n');
}

export function registerSecurityCommands(program: Command): void {
  const security = program.command('security').description(`Medidas de seguridad del servidor: se activan o apagan una a una (${MEASURES.join(', ')})`);

  security
    .command('list', { isDefault: true })
    .description('Cada medida: qué hace, si está activa y lo elegido')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await listSecurity(sys);
        out.result(r, () =>
          r.measures
            .map((m) =>
              [
                `${m.active ? '✓' : '·'} ${m.title} [${m.id}]: ${m.active ? 'activa' : 'inactiva'} (${LABEL[m.setting]})${m.recommended ? ': recomendada' : ''}`,
                `    ${m.what}`,
                `    Por qué: ${m.why}`,
                ...(m.note ? [`    ${m.note}`] : []),
                `    ${m.active ? 'Apagar' : 'Activar'}: ${m.command}`,
              ].join('\n'),
            )
            .join('\n\n') + summary(r.measures.filter((m) => m.recommended).length),
        );
        return 0;
      }),
    );

  security
    .command('set')
    .argument('<medida>', MEASURES.join(', '))
    .argument('<valor>', 'on (activar) u off (apagar)')
    .option('--check', 'muestra lo que haría y lo que puede afectar, sin cambiar nada')
    .option('-y, --yes', 'confirma aunque haya avisos')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Activa o apaga una medida y la aplica en el servidor')
    .action(
      action(async (id: string, value: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { check?: boolean; yes?: boolean }>();
        const { sys, out } = cliSys(g);
        let yes = Boolean(g.yes);
        if (!g.check && !yes && isInteractive() && !g.json) {
          const preview = await setSecurity(sys, id, value, { check: true });
          if (preview.blocked) throw new ForbiddenError(preview.blocked);
          if (preview.warnings.length > 0) {
            process.stderr.write(`${describeChange(preview)}\n\n`);
            yes = await confirm('¿Seguir?');
            if (!yes) {
              out.info('No se cambió nada.');
              return 0;
            }
          }
        }
        const r = await setSecurity(sys, id, value, { ...(g.check ? { check: true } : {}), yes });
        out.result(r, () => (r.applied ? `${r.changed ? 'Listo' : 'Sin cambios'}: ${r.measure} ${r.active_after ? 'activa' : 'inactiva'}.` : describeChange(r)));
        return 0;
      }),
    );

  security
    .command('apply')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Aplica las medidas elegidas en server.yml (lo hace también el instalador); las no elegidas no se tocan')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<DryRun>());
        const r = await applySecurity(sys, (await loadConfig(sys.paths)).server);
        out.result(r, () => (r.changed ? 'Medidas de seguridad aplicadas.' : 'Medidas de seguridad sin cambios.'));
        return 0;
      }),
    );
}
