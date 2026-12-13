import type { Command } from 'commander';
import { installerConfig, loadConfig, runDoctor, writeSystemFiles } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { action } from '../run';

export function registerSystemCommands(program: Command): void {
  program
    .command('doctor')
    .description('Revisa la salud del servidor: servicios, configuración, certificados, disco y backups')
    .option('--alert', 'envía una alerta si hay problemas (lo usa cron)')
    .action(
      action(async (_opts: { alert?: boolean }, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const report = await runDoctor(sys);
        out.result(report, () =>
          [
            ...report.checks.map((c) => `${c.level === 'ok' ? '✓' : c.level === 'warning' ? '!' : '✗'} ${c.message}`),
            report.ok ? 'Todo en orden.' : 'Hay problemas que revisar.',
          ].join('\n'),
        );
        return report.ok ? 0 : 1;
      }),
    );

  const internal = program.command('internal', { hidden: true }).description('Comandos internos que usa el instalador');

  internal
    .command('installer-config')
    .requiredOption('--config <archivo>', 'server.yml a validar')
    .action(
      action(async (opts: { config: string }) => {
        const { lines } = await installerConfig(opts.config);
        process.stdout.write(`${lines.join('\n')}\n`);
        return 0;
      }),
    );

  internal
    .command('system-files')
    .option('--default-site', 'instala el servidor por defecto de Nginx')
    .option('--skip-nginx', 'no toca Nginx')
    .option('--dry-run', 'muestra qué cambiaría sin aplicarlo')
    .action(
      action(async (opts: { defaultSite?: boolean; skipNginx?: boolean; dryRun?: boolean }, cmd: Command) => {
        const { sys, out } = cliSys({ ...cmd.optsWithGlobals<GlobalOptions>(), dryRun: Boolean(opts.dryRun) });
        const model = await loadConfig(sys.paths);
        const changed = await writeSystemFiles(sys, model.server, model.apps.values(), {
          ...(opts.defaultSite ? { defaultSite: true } : {}),
          ...(opts.skipNginx ? { skipNginx: true } : {}),
        });
        out.info(changed ? 'Archivos del sistema actualizados.' : 'Archivos del sistema sin cambios.');
        return 0;
      }),
    );
}
