import type { Command } from 'commander';
import {
  alertTest,
  backupRestoreAll,
  backupRun,
  cleanup,
  configPush,
  configRestore,
  ForbiddenError,
  InvalidInputError,
  listModules,
  loadConfig,
  logs,
  parseEnvRef,
  selfRollback,
  startBackgroundUpdate,
  selfUpdate,
  setModule,
  status,
  versionInfo,
  type ConfigModel,
} from '@hangar/core';
import { cliSys, fromPanel, type GlobalOptions } from '../context';
import { confirm, isInteractive } from '../prompt';
import { action } from '../run';

type Opts = GlobalOptions & { dryRun?: boolean; yes?: boolean };

async function loadOptional(sys: { paths: Parameters<typeof loadConfig>[0] }): Promise<ConfigModel | undefined> {
  try {
    return await loadConfig(sys.paths);
  } catch {
    return undefined;
  }
}

/** --yes, o una confirmación interactiva si hay terminal. */
async function confirmed(g: Opts, question: string): Promise<boolean> {
  if (g.yes || g.dryRun) return Boolean(g.yes);
  if (!g.json && isInteractive()) return confirm(question);
  return false;
}

export function registerOpsCommands(program: Command): void {
  // ------------------------------------------------------------------ status y logs
  program
    .command('status')
    .argument('[app]', 'app o proyecto (por defecto, todos)')
    .description('Apps y entornos con estado, dominio, puerto, release, CPU y RAM')
    .action(
      action(async (app: string | undefined, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const rows = await status(sys, await loadConfig(sys.paths), app);
        out.result(rows, () =>
          rows.length === 0
            ? 'No hay apps registradas.'
            : out.table(
                rows.map((r) => ({
                  ...r,
                  cpu: r.cpu !== undefined ? `${r.cpu} %` : '',
                  memory_mb: r.memory_mb !== undefined ? `${r.memory_mb} MB` : '',
                  last: r.last_deploy ? `${r.last_deploy.slice(0, 16).replace('T', ' ')} ${r.last_result}` : '',
                })),
                [
                  { key: 'ref', label: 'ENTORNO' },
                  { key: 'state', label: 'ESTADO' },
                  { key: 'domain', label: 'DOMINIO' },
                  { key: 'port', label: 'PUERTO' },
                  { key: 'release', label: 'RELEASE' },
                  { key: 'cpu', label: 'CPU' },
                  { key: 'memory_mb', label: 'RAM' },
                  { key: 'last', label: 'ÚLTIMO DEPLOY' },
                ],
              ),
        );
        return 0;
      }),
    );

  program
    .command('logs')
    .argument('<ref>', '<app>@<entorno> o <proyecto>[/<componente>]@<entorno>')
    .option('-f, --follow', 'sigue mostrando lo nuevo')
    .option('-n, --lines <n>', 'líneas por archivo', '100')
    .option('--app', 'solo los logs de la app (PM2)')
    .option('--nginx', 'solo los logs de Nginx')
    .description('Logs de PM2 y de Nginx del entorno')
    .action(
      action(async (refText: string, opts: { follow?: boolean; lines: string; app?: boolean; nginx?: boolean }, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        if (opts.app && opts.nginx) throw new InvalidInputError('usa solo una de --app o --nginx');
        const r = await logs(sys, await loadConfig(sys.paths), parseEnvRef(refText), {
          lines: Number(opts.lines),
          ...(opts.follow ? { follow: true } : {}),
          ...(opts.app ? { only: 'app' as const } : opts.nginx ? { only: 'nginx' as const } : {}),
        });
        if (r.files.length === 0) out.info('Todavía no hay logs para ese entorno.');
        else if (!opts.follow) out.result(r, () => r.output ?? '');
        return 0;
      }),
    );

  // ------------------------------------------------------------------ backups
  const backup = program.command('backup').description('Backups de bases, .env y certificados');
  backup
    .command('run')
    .option('--scheduled', 'lo usa cron')
    .option('--dry-run', 'muestra lo que haría sin cambiar nada')
    .description('Hace los backups del día y la copia externa')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        const r = await backupRun(sys, await loadConfig(sys.paths));
        out.result(r, () =>
          [
            ...r.databases.map((d) => `${d.skipped ? '-' : '✓'} ${d.ref}: ${d.skipped ?? d.file}${d.weekly ? ' (+ semanal)' : ''}`),
            `.env cifrados: ${r.envs.length}`,
            ...(r.certs ? [`Certificados: ${r.certs}`] : []),
            `Copia externa: ${r.remote?.ok ? 'al día' : (r.remote?.skipped ?? r.remote?.error ?? '-')}`,
            ...r.errors.map((e) => `✗ ${e}`),
            r.ok ? 'Backups listos.' : 'Hubo errores en los backups.',
          ].join('\n'),
        );
        return r.ok ? 0 : 1;
      }),
    );
  backup
    .command('restore')
    .requiredOption('--all', 'recupera todas las bases, .env y certificados desde la copia externa')
    .option('-y, --yes', 'no pide confirmación')
    .option('--dry-run', 'muestra lo que haría sin cambiar nada')
    .description('Recupera un servidor desde la copia externa (después: hangar apply --all)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        const yes = await confirmed(g, 'Se bajará la copia externa y se recuperarán bases, .env y certificados que falten. ¿Seguir?');
        const r = await backupRestoreAll(sys, await loadConfig(sys.paths), { yes });
        out.result(r, () =>
          [
            ...r.databases.map((d) => `${d.from ? '✓' : '-'} base ${d.ref}: ${d.from ?? d.skipped}`),
            ...r.envs.map((d) => `${d.from ? '✓' : '-'} .env ${d.ref}: ${d.from ?? d.skipped}`),
            ...(r.certs ? [`${r.certs.from ? '✓' : '-'} certificados: ${r.certs.from ?? r.certs.skipped}`] : []),
            '',
            'Siguientes pasos:',
            ...r.next.map((n, i) => `  ${i + 1}. ${n}`),
          ].join('\n'),
        );
        return 0;
      }),
    );

  // ------------------------------------------------------------------ config push / restore
  const config = program.command('config').description('Configuración del servidor en el repo infra-<servidor>');
  config
    .command('push')
    .description('Sube /etc/hangar al repo infra-<servidor> (lo usa cron)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await configPush(sys, await loadConfig(sys.paths));
        out.result(r, () => (r.pushed ? `Configuración subida a ${r.repo} (${r.branch}).` : `No se subió: ${r.reason}.`));
        return 0;
      }),
    );
  config
    .command('restore')
    .argument('<repo>', 'git@github.com:<owner>/infra-<servidor>.git')
    .option('--branch <rama>', 'rama del repo', 'main')
    .option('-y, --yes', 'reemplaza la configuración aunque ya haya apps registradas')
    .option('--dry-run', 'muestra lo que haría sin cambiar nada')
    .description('Trae server.yml y el registro desde un repo infra-<servidor>')
    .action(
      action(async (repo: string, opts: { branch: string }, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        const r = await configRestore(sys, repo, { branch: opts.branch, ...(g.yes ? { yes: true } : {}) });
        out.result(r, () => `Restaurado desde ${r.repo}: ${r.files.join(', ')}.\nApps: ${r.apps.join(', ') || 'ninguna'}.\nSiguiente paso: hangar backup restore --all, y después hangar apply --all.`);
        return 0;
      }),
    );

  // ------------------------------------------------------------------ cleanup
  program
    .command('cleanup')
    .option('--dry-run', 'muestra lo que borraría')
    .description('Borra temporales viejos y releases que sobran (lo usa cron)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        const r = await cleanup(sys, await loadConfig(sys.paths));
        out.result(r, () =>
          [`Temporales borrados: ${r.tmp.length}`, ...r.releases.map((x) => `${x.ref}: ${x.removed.length} release(s) borradas`), ...r.errors.map((e) => `✗ ${e}`)].join('\n'),
        );
        return r.errors.length === 0 ? 0 : 1;
      }),
    );

  // ------------------------------------------------------------------ alertas
  const alert = program.command('alert').description('Alertas por email o Telegram');
  alert
    .command('test')
    .description('Envía una alerta de prueba')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await alertTest(sys, (await loadConfig(sys.paths)).server);
        out.result(r, () => r.map((d) => `${d.ok ? '✓' : '✗'} ${d.channel}${d.error ? `: ${d.error}` : ''}`).join('\n'));
        return r.every((d) => d.ok) ? 0 : 1;
      }),
    );

  // ------------------------------------------------------------------ módulos
  const module = program.command('module').description('Módulos opcionales (por ejemplo el panel)');
  for (const [name, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    module
      .command(name)
      .argument('<módulo>')
      .option('--dry-run', 'muestra lo que haría sin cambiar nada')
      .description(enabled ? 'Activa un módulo y corre su instalador' : 'Desactiva un módulo (nunca borra datos)')
      .action(
        action(async (mod: string, _o: unknown, cmd: Command) => {
          const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
          const r = await setModule(sys, mod, enabled);
          out.result(r, () => `${r.output.trimEnd()}\nMódulo ${r.module} ${r.enabled ? 'activado' : 'desactivado'}${r.changed ? '' : ' (ya lo estaba)'}.`);
          return 0;
        }),
      );
  }
  module
    .command('list')
    .description('Módulos disponibles y su estado')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await listModules(sys);
        out.result(r, () => r.map((m) => `${m.enabled ? '●' : '○'} ${m.module}${m.available ? '' : ' (no disponible en esta versión)'}`).join('\n'));
        return 0;
      }),
    );

  // ------------------------------------------------------------------ versiones
  program
    .command('version')
    .description('Versión activa y última disponible')
    .option('--refresh', 'guarda el resultado para el aviso del panel (el botón Buscar ahora)')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<GlobalOptions & { refresh?: boolean }>();
        const { sys, out } = cliSys(g);
        const r = await versionInfo(sys, await loadOptional(sys), { remember: Boolean(g.refresh) });
        out.result(r, () =>
          [
            `hangar ${r.active}`,
            r.latest ? `Última disponible: ${r.latest}${r.update_available ? ` (actualiza con: hangar self-update ${r.latest} --check)` : ' (al día)'}` : r.error ? `No se pudo consultar la última versión: ${r.error}` : 'Sin origen de actualizaciones (updates.source).',
            ...(r.previous ? [`Anterior: ${r.previous} (hangar self-update --rollback)`] : []),
          ].join('\n'),
        );
        return 0;
      }),
    );

  program
    .command('self-update')
    .argument('[versión]', 'versión a instalar, por ejemplo 1.3.0')
    .option('--check', 'muestra el changelog, las migraciones y el diff de vhosts sin aplicar')
    .option('--rollback', 'vuelve a la versión anterior')
    .option('--background', 'la lanza aparte con systemd-run y vuelve enseguida (la usa el panel; solo versiones finales de la misma mayor)')
    .option('-y, --yes', 'no pide confirmación')
    .option('--dry-run', 'igual que --check')
    .description('Instala otra versión de hangar (sin reiniciar apps)')
    .action(
      action(async (version: string | undefined, opts: { check?: boolean; rollback?: boolean; background?: boolean }, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts>();
        const { sys, out } = cliSys(g);
        if ([opts.rollback, opts.check, opts.background].filter(Boolean).length > 1) throw new InvalidInputError('--rollback, --check y --background no se combinan');
        if (fromPanel() && !opts.check && !opts.background) throw new ForbiddenError('desde el panel, self-update solo con --check o --background');
        if (opts.background) {
          if (!version) throw new InvalidInputError('indica la versión');
          const r = await startBackgroundUpdate(sys, version);
          out.result(r, () => `Actualización a ${r.to} lanzada (${r.unit}). Síguela con journalctl -u ${r.unit} -f`);
          return 0;
        }
        if (opts.rollback) {
          if (version) throw new InvalidInputError('--rollback no lleva versión');
          let yes = Boolean(g.yes);
          try {
            const r = await selfRollback(sys, { yes });
            out.result(r, () => `hangar volvió de ${r.from} a ${r.to}.`);
          } catch (e) {
            if (yes || !(e as Error).message.includes('--yes') || g.json || !isInteractive()) throw e;
            out.info((e as Error).message.replace(/\nConfirma con --yes$/, ''));
            yes = await confirm('¿Volver a la versión anterior de todas formas?');
            if (!yes) return 0;
            const r = await selfRollback(sys, { yes });
            out.result(r, () => `hangar volvió de ${r.from} a ${r.to}.`);
          }
          return 0;
        }
        if (!version) throw new InvalidInputError('indica la versión (hangar version muestra la última)');
        const model = await loadConfig(sys.paths);
        const check = Boolean(opts.check || g.dryRun);
        if (!check && !g.yes && !g.json && isInteractive()) {
          const plan = await selfUpdate(sys, model, version, { check: true });
          if (plan.from === plan.to) {
            out.info(`hangar ${plan.to} ya es la versión activa.`);
            return 0;
          }
          out.info(describeCheck(plan));
          if (!(await confirm(`¿Actualizar de ${plan.from} a ${plan.to}?`))) return 0;
        }
        const r = await selfUpdate(sys, model, version, { check });
        out.result(r, () => (r.check ? describeCheck(r) : r.changed ? `hangar ${r.to} activo (antes ${r.from}). Las apps no se reiniciaron.` : `hangar ${r.to} ya era la versión activa.`));
        return 0;
      }),
    );
}

function describeCheck(r: Awaited<ReturnType<typeof selfUpdate>>): string {
  const c = r.check!;
  return [
    `Actualización de ${r.from} a ${r.to}`,
    '',
    c.changelog || '(sin notas en el CHANGELOG)',
    '',
    c.migrations.length > 0 ? `Migraciones de configuración:\n${c.migrations.map((m) => `  ${m.file}: ${m.from} → ${m.to} (${m.applied.join(', ')})`).join('\n')}` : 'Sin migraciones de configuración.',
    '',
    c.vhosts.length > 0 ? `Vhosts que cambian:\n${c.vhosts.map((v) => v.diff).join('\n')}` : 'Los vhosts no cambian.',
  ].join('\n');
}
