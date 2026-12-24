import type { Command } from 'commander';
import { auditQuery, backupDelete, backupList, deployHistory, InvalidInputError, loadConfig, parseEnvRef, parseRef, systemInfo } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { action } from '../run';
import { confirmData } from './db';

const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Comandos de solo lectura que usa el panel (y que sirven igual en la terminal). */
export function registerInsightCommands(program: Command): void {
  program
    .command('deploys')
    .description('Historial de deploys, promociones y rollbacks de un entorno')
    .argument('<ref>', '<app>[@entorno] o <proyecto>/<componente>[@entorno] (sin entorno: prod)')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await deployHistory(sys, await loadConfig(sys.paths), parseRef(refText));
        out.result(r, () =>
          r.deploys.length === 0
            ? `${r.ref}: sin deploys todavía.`
            : out.table(
                r.deploys.map((d) => ({ ...d, duration: d.duration_ms ? `${Math.round(d.duration_ms / 1000)} s` : '', kind: d.kind ?? 'deploy' })),
                [
                  { key: 'at', label: 'FECHA (UTC)' },
                  { key: 'kind', label: 'TIPO' },
                  { key: 'release', label: 'RELEASE' },
                  { key: 'branch', label: 'RAMA' },
                  { key: 'result', label: 'RESULTADO' },
                  { key: 'duration', label: 'DURACIÓN' },
                  { key: 'actor', label: 'QUIÉN' },
                ],
              ),
        );
        return 0;
      }),
    );

  program
    .command('system')
    .description('CPU, RAM, disco y versiones del servidor')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await systemInfo(sys);
        out.result(r, () =>
          [
            `${r.hostname} · ${r.versions.os ?? ''} · encendido hace ${Math.floor(r.uptime_s / 86400)} d ${Math.floor((r.uptime_s % 86400) / 3600)} h`,
            `CPU: ${r.cpus} núcleos, carga ${r.load.join(' / ')}`,
            `RAM: ${r.memory.used_mb} de ${r.memory.total_mb} MB (${r.memory.percent} %)`,
            ...(r.disk ? [`Disco: ${r.disk.used_gb} de ${r.disk.total_gb} GB (${r.disk.percent} %)`] : []),
            `hangar ${r.versions.hangar} · Node ${r.versions.node_tool}${r.versions.nginx ? ` · Nginx ${r.versions.nginx}` : ''}`,
          ].join('\n'),
        );
        return 0;
      }),
    );

  program
    .command('audit')
    .description('Registro de auditoría: quién hizo qué, cuándo y con qué resultado')
    .option('--app <app>', 'solo las acciones sobre esta app o proyecto')
    .option('--user <usuario>', 'solo las de este usuario')
    .option('--command <comando>', 'solo este comando, por ejemplo "deploy"')
    .option('--origin <origen>', 'cli, ci, panel o cron')
    .option('-n, --limit <n>', 'cuántas entradas (máximo 2000)', '50')
    .action(
      action(async (_o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<GlobalOptions & { app?: string; user?: string; command?: string; origin?: string; limit: string }>();
        const limit = Number(g.limit);
        if (!Number.isInteger(limit) || limit < 1) throw new InvalidInputError(`--limit inválido: ${g.limit}`);
        const { sys, out } = cliSys(g);
        const rows = await auditQuery(sys, { ...(g.app ? { app: g.app } : {}), ...(g.user ? { user: g.user } : {}), ...(g.command ? { command: g.command } : {}), ...(g.origin ? { origin: g.origin } : {}), limit });
        out.result(rows, () =>
          out.table(
            rows.map((e) => ({ ...e, args: Object.entries(e.args).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ') })),
            [
              { key: 'ts', label: 'FECHA (UTC)' },
              { key: 'origin', label: 'ORIGEN' },
              { key: 'user', label: 'USUARIO' },
              { key: 'command', label: 'COMANDO' },
              { key: 'args', label: 'ARGUMENTOS' },
              { key: 'result', label: 'RESULTADO' },
            ],
          ),
        );
        return 0;
      }),
    );

  const backup = program.commands.find((c) => c.name() === 'backup');
  if (!backup) throw new Error('registerInsightCommands va después de registerOpsCommands');
  backup
    .command('delete')
    .description('Elimina un respaldo local (los nombres salen de hangar backup list)')
    .argument('<ref>', '<app>@<entorno> o <proyecto>/<componente>@<entorno>')
    .argument('<tipo>', 'daily, weekly, snapshot o env')
    .argument('<archivo>', 'nombre del archivo')
    .option('-y, --yes', 'no pide confirmación')
    .option('--confirm <app>', 'confirmación para entornos protegidos')
    .option('--dry-run', 'muestra lo que haría sin cambiar nada')
    .action(
      action(async (refText: string, kind: string, file: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<GlobalOptions & { dryRun?: boolean; yes?: boolean; confirm?: string }>();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const ref = parseEnvRef(refText);
        const c = g.dryRun ? {} : await confirmData(g, ref.app, `¿Eliminar el respaldo ${file} de ${refText}? No se puede deshacer.`, async () => model.apps.get(ref.app)?.units.some((u) => u.env === ref.env && u.protected) ?? false);
        const r = await backupDelete(sys, model, ref, kind, file, c);
        out.result(r, () => `${g.dryRun ? 'Se eliminaría' : 'Eliminado'} ${r.file} (${r.kind}) de ${r.ref}.`);
        return 0;
      }),
    );
  backup
    .command('list')
    .description('Respaldos locales por entorno y el resultado del último backup')
    .argument('[app]', 'app o proyecto (por defecto, todos)')
    .action(
      action(async (app: string | undefined, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const r = await backupList(sys, await loadConfig(sys.paths), app ? parseRef(app).app : undefined);
        out.result(r, () =>
          [
            r.last_run ? `Último backup: ${r.last_run.at} — ${r.last_run.ok ? 'correcto' : 'con errores'}${r.last_run.remote_ok === false ? ' (la copia externa falló)' : ''}` : 'Todavía no hay backups programados.',
            '',
            out.table(r.files.map((f) => ({ ...f, size: kb(f.size) })), [
              { key: 'ref', label: 'ENTORNO' },
              { key: 'kind', label: 'TIPO' },
              { key: 'file', label: 'ARCHIVO' },
              { key: 'size', label: 'TAMAÑO' },
              { key: 'at', label: 'FECHA (UTC)' },
            ]),
          ].join('\n'),
        );
        return 0;
      }),
    );
}
