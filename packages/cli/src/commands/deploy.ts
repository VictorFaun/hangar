import type { Command } from 'commander';
import { deployCommand, InvalidInputError, listReleases, migrationHook, loadConfig, parseEnvRef, parseRef, promote, reexecAsApps, releaseDelete, rollback, shouldReexecAsApps, type DeployResult } from '@hangar/core';
import { cliSys, type GlobalOptions } from '../context';
import { confirm, isInteractive } from '../prompt';
import { action } from '../run';
import { confirmData } from './db';

interface Opts extends GlobalOptions {
  dryRun?: boolean;
  yes?: boolean;
}

function summary(r: DeployResult): string {
  return `${r.ref}: ${r.release} activa (${(r.duration_ms / 1000).toFixed(1)} s)`;
}

export function registerDeployCommands(program: Command): void {
  program
    .command('deploy')
    .description('Activa una release ya subida (la usa ci-gate)')
    .argument('<ref>', '<app>@<entorno> o <proyecto>/<componente>@<entorno>')
    .argument('<release>', 'YYYYMMDD-HHMMSS-<sha7>')
    .action(
      action(async (refText: string, release: string, _o: unknown, cmd: Command) => {
        if (shouldReexecAsApps()) return reexecAsApps();
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        const r = await deployCommand(sys, await loadConfig(sys.paths), parseEnvRef(refText), release, { beforeActivate: migrationHook(sys) });
        out.result(r, () => summary(r));
        return 0;
      }),
    );

  program
    .command('rollback')
    .description('Vuelve a la release anterior o a la indicada')
    .argument('<ref>', '<app>@<entorno> o <proyecto>/<componente>@<entorno>')
    .argument('[release]')
    .action(
      action(async (refText: string, release: string | undefined, _o: unknown, cmd: Command) => {
        if (shouldReexecAsApps()) return reexecAsApps();
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        const r = await rollback(sys, await loadConfig(sys.paths), parseEnvRef(refText), release);
        out.result(r, () => summary(r));
        return 0;
      }),
    );

  program
    .command('releases')
    .description('Lista las releases guardadas con fecha y commit')
    .argument('<ref>', '<app>[@entorno] (sin entorno: prod)')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        const rows = await listReleases(sys, await loadConfig(sys.paths), parseRef(refText));
        out.result(rows, () =>
          out.table(
            rows.map((r) => ({ ...r, current: r.current ? '← activa' : '', origin: r.promoted_from ? `desde ${r.promoted_from}` : (r.branch ?? '') })),
            [
              { key: 'release', label: 'RELEASE' },
              { key: 'date', label: 'FECHA' },
              { key: 'commit', label: 'COMMIT' },
              { key: 'origin', label: 'ORIGEN' },
              { key: 'current', label: '' },
            ],
          ),
        );
        return 0;
      }),
    );

  program
    .command('release')
    .description('Maneja una release guardada')
    .command('delete')
    .description('Elimina una release guardada (nunca la activa)')
    .argument('<ref>', '<app>@<entorno> o <proyecto>/<componente>@<entorno>')
    .argument('<release>', 'YYYYMMDD-HHMMSS-<sha7>')
    .option('-y, --yes', 'no pide confirmación')
    .option('--confirm <app>', 'confirmación para entornos protegidos')
    .option('--dry-run', 'muestra lo que haría sin cambiar nada')
    .action(
      action(async (refText: string, release: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { confirm?: string }>();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const ref = parseEnvRef(refText);
        const c = g.dryRun ? {} : await confirmData(g, ref.app, `¿Eliminar la release ${release} de ${refText}? No se podrá volver a ella.`, async () => model.apps.get(ref.app)?.units.some((u) => u.env === ref.env && u.protected) ?? false);
        const r = await releaseDelete(sys, model, ref, release, c);
        out.result(r, () => `${g.dryRun ? 'Se eliminaría' : 'Eliminada'} la release ${r.release} de ${r.ref}. Quedan ${r.remaining}.`);
        return 0;
      }),
    );

  program
    .command('promote')
    .description('Activa en un entorno exactamente la release que corre en otro, sin recompilar')
    .argument('<app>', '<app> o <proyecto>[/<componente>]')
    .requiredOption('--from <entorno>')
    .requiredOption('--to <entorno>')
    .option('-y, --yes', 'no pide confirmación en entornos protegidos')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { from: string; to: string }>();
        const ref = parseRef(refText);
        if (ref.env) throw new InvalidInputError('promote recibe la app sin entorno: usa --from y --to');
        let yes = Boolean(g.yes);
        // La confirmación se pide antes de re-ejecutar como apps (necesita la terminal).
        if (!yes && !g.json && isInteractive()) yes = await confirm(`¿Promover ${refText} de ${g.from} a ${g.to}?`);
        if (shouldReexecAsApps()) {
          if (yes && !process.argv.includes('--yes') && !process.argv.includes('-y')) process.argv.push('--yes');
          return reexecAsApps();
        }
        const { sys, out } = cliSys(g);
        const results = await promote(sys, await loadConfig(sys.paths), ref, g.from, g.to, { yes, beforeActivate: migrationHook(sys) });
        out.result(results, () => results.map(summary).join('\n'));
        return 0;
      }),
    );
}
