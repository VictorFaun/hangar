import type { Command } from 'commander';
import { applySecurity, doctorAlert, formatDoctor, formatReport, installerConfig, serverReport, loadConfig, regenerateAll, runDoctor, upgradeApply, upgradePlan, VERSION, writeSystemFiles } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { action } from '../run';

export function registerSystemCommands(program: Command): void {
  program
    .command('doctor')
    .description('Revisa la salud del servidor: servicios, configuración, certificados, disco y backups')
    .option('--alert', 'envía una alerta si hay problemas (lo usa cron)')
    .action(
      action(async (opts: { alert?: boolean }, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const report = await runDoctor(sys, undefined, { baseline: Boolean(opts.alert) });
        const alert = opts.alert ? await doctorAlert(sys, (await loadConfig(sys.paths)).server, report) : undefined;
        out.result(alert ? { ...report, alert } : report, () =>
          [
            formatDoctor(report),
            ...(alert ? [`Alerta: ${alert.sent ? 'enviada' : 'no enviada'} (${alert.reason})${alert.deliveries.filter((d) => !d.ok).map((d) => `; ${d.channel}: ${d.error}`).join('')}`] : []),
          ].join('\n'),
        );
        return report.ok ? 0 : 1;
      }),
    );

  program
    .command('report')
    .description('Informe completo del servidor para revisar o compartir: doctor, apps, deploys, backups y errores recientes')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const report = await serverReport(sys);
        out.result(report, () => formatReport(report));
        return 0;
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
    .option('--server-yml <archivo>', 'server.yml a usar si todavía no está en /etc/hangar (dry-run del instalador)')
    .action(
      action(async (opts: { defaultSite?: boolean; skipNginx?: boolean; dryRun?: boolean; serverYml?: string }, cmd: Command) => {
        const { sys, out } = cliSys({ ...cmd.optsWithGlobals<GlobalOptions>(), dryRun: Boolean(opts.dryRun) });
        const model = await loadConfig(opts.serverYml ? { ...sys.paths, serverYml: opts.serverYml } : sys.paths);
        const changed = await writeSystemFiles(sys, model.server, model.apps.values(), {
          ...(opts.defaultSite ? { defaultSite: true } : {}),
          ...(opts.skipNginx ? { skipNginx: true } : {}),
        });
        out.info(changed ? 'Archivos del sistema actualizados.' : 'Archivos del sistema sin cambios.');
        return 0;
      }),
    );

  internal
    .command('security')
    .description('Aplica las medidas de seguridad de server.yml (SSH, firewall, fail2ban, actualizaciones; D-112)')
    .option('--dry-run', 'muestra qué cambiaría sin aplicarlo')
    .option('--server-yml <archivo>', 'server.yml a usar si todavía no está en /etc/hangar (dry-run del instalador)')
    .action(
      action(async (opts: { dryRun?: boolean; serverYml?: string }, cmd: Command) => {
        const { sys, out } = cliSys({ ...cmd.optsWithGlobals<GlobalOptions>(), dryRun: Boolean(opts.dryRun) });
        const model = await loadConfig(opts.serverYml ? { ...sys.paths, serverYml: opts.serverYml } : sys.paths);
        const r = await applySecurity(sys, model.server);
        out.info(r.changed ? 'Seguridad: actualizada.' : 'Seguridad: sin cambios.');
        return 0;
      }),
    );

  internal
    .command('upgrade-plan')
    .description('Lo que cambiaría al instalar esta versión (lo usa self-update --check)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        out.result(await upgradePlan(sys, VERSION));
        return 0;
      }),
    );

  internal
    .command('upgrade-apply')
    .description('Migra la configuración y regenera con esta versión (lo usa self-update)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        out.result(await upgradeApply(sys));
        return 0;
      }),
    );

  internal
    .command('regenerate')
    .description('Vuelve a escribir archivos del sistema y vhosts con esta versión')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        out.result(await regenerateAll(sys, await loadConfig(sys.paths)));
        return 0;
      }),
    );
}
