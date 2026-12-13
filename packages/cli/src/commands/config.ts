import type { Command } from 'commander';
import { findUnits, formatIssue, getApp, hasErrors, InvalidInputError, loadConfig, parseRef, type ConfigIssue } from '@hangar/core';
import { cliContext, type GlobalOptions } from '../context';
import { action } from '../run';

export function registerConfigCommands(program: Command): void {
  program
    .command('validate')
    .description('Valida server.yml y los registros sin cambiar nada')
    .argument('[app]', 'app o proyecto a validar (por defecto, todos)')
    .action(
      action(async (app: string | undefined, _opts: unknown, cmd: Command) => {
        const { paths, out } = cliContext(cmd.optsWithGlobals<GlobalOptions>());
        const model = await loadConfig(paths);
        let issues: ConfigIssue[] = model.issues;
        if (app !== undefined) {
          const ref = parseRef(app);
          if (ref.env || ref.component) throw new InvalidInputError('validate recibe solo el nombre de la app o proyecto');
          getApp(model, ref.app);
          issues = issues.filter((i) => i.file === `apps/${ref.app}.yml` || i.file === 'server.yml');
        }
        const ok = !hasErrors(issues);
        const apps = app ? [app] : [...model.apps.keys()];
        const envs = apps.reduce((n, a) => n + (model.apps.get(a)?.units.length ?? 0), 0);
        out.result({ ok, issues }, () => {
          const lines = issues.map(formatIssue);
          if (ok) lines.push(`Configuración válida: ${apps.length} apps o proyectos, ${envs} entornos.`);
          else lines.push(`Configuración con errores: ${issues.filter((i) => i.level === 'error').length}.`);
          return lines.join('\n');
        });
        return ok ? 0 : 2;
      }),
    );

  program
    .command('show')
    .description('Muestra la configuración final de un entorno, ya resuelta')
    .argument('<ref>', '<app>@<entorno> o <proyecto>[/<componente>]@<entorno> (sin entorno: prod)')
    .action(
      action(async (refText: string, _opts: unknown, cmd: Command) => {
        const { paths, out } = cliContext(cmd.optsWithGlobals<GlobalOptions>());
        const model = await loadConfig(paths);
        const units = findUnits(model, parseRef(refText), 'prod');
        for (const i of model.issues.filter((x) => x.level === 'error')) out.warn(formatIssue(i));
        const data = units.map(({ file: _file, ...u }) => u);
        out.result(units.length === 1 ? data[0] : data, (d) => out.yaml(d));
        return 0;
      }),
    );
}
