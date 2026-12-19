import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import {
  apply,
  applyAll,
  dbClone,
  envAdd,
  envList,
  envRemove,
  ForbiddenError,
  getApp,
  InvalidInputError,
  loadConfig,
  openEditor,
  parseEnvRef,
  parseRef,
  pause,
  projectMerge,
  projectSplit,
  removeApp,
  restart,
  resume,
  varsEditSave,
  varsEditText,
  varsList,
  varsSet,
  varsUnset,
  withSys,
  type ApplyReport,
  type ConfigModel,
  type ConfirmOptions,
  type Sys,
  type UnitAction,
} from '@hangar/core';
import { cliSys, fromPanel, readStdin, type GlobalOptions } from '../context';
import { ask, confirm, isInteractive } from '../prompt';
import { action } from '../run';

export interface DryRun extends GlobalOptions {
  dryRun?: boolean;
  yes?: boolean;
}

function applySummary(r: ApplyReport): string {
  const lines = r.units.map((u) => {
    const parts = [u.domain ?? '(bajo la web)'];
    if (u.port) parts.push(`puerto ${u.port}`);
    if (u.database) parts.push(`base ${u.database.name}${u.database.adopted ? ' (existente)' : u.database.created ? ' (nueva)' : ''}`);
    if (u.cert) parts.push(`certificado ${u.cert.name} (${u.cert.action})`);
    if (u.legacy.length > 0) parts.push(`reemplazó ${u.legacy.join(', ')} (copia en /var/lib/hangar/legacy)`);
    if (u.paused) parts.push('pausado');
    return `  ${u.ref}: ${parts.join(', ')}${u.changed ? '' : ' — sin cambios'}`;
  });
  lines.push(r.changed ? 'Listo.' : 'Sin cambios: todo estaba al día.');
  return lines.join('\n');
}

function actionsSummary(list: UnitAction[]): string {
  return list.map((a) => `  ${a.ref}: ${a.action}`).join('\n');
}

/**
 * Aplica con vista previa: con TTY (y sin --yes, --json ni --dry-run) primero muestra los cambios
 * en modo --dry-run y pide confirmación (plan 1.3). La usan apply, new y edit.
 */
export async function applyWithPreview(
  g: DryRun,
  { sys, out }: ReturnType<typeof cliSys>,
  model: ConfigModel,
  run: (sys: Sys, model: ConfigModel) => Promise<ApplyReport>,
): Promise<number> {
  if (!g.dryRun && !g.yes && !g.json && isInteractive()) {
    const preview = withSys(sys, { dryRun: true, changes: [], log: { ...sys.log, change: (c) => out.info(`  · ${c.action}: ${c.target}${c.detail ? ` (${c.detail})` : ''}${c.diff ? `\n${c.diff}` : ''}`) } });
    out.info('Cambios que se aplicarán:');
    await run(preview, model);
    if (preview.changes.length === 0) {
      out.info('Sin cambios: todo estaba al día.');
      return 0;
    }
    if (!(await confirm('¿Aplicar estos cambios?'))) {
      out.info('Cancelado.');
      return 0;
    }
  }
  const report = await run(sys, model);
  out.result(report, () => applySummary(report));
  return 0;
}

/** Confirmación de comandos destructivos: interactiva, --yes o --confirm <app>. */
async function confirmation(opts: { yes?: boolean; confirm?: string; json?: boolean }, question: string): Promise<ConfirmOptions> {
  if (opts.confirm) return { confirm: opts.confirm };
  if (opts.yes) return { yes: true };
  if (!opts.json && isInteractive()) return { yes: await confirm(question) };
  return {};
}

export function registerAppCommands(program: Command): void {
  program
    .command('apply')
    .description('Crea o actualiza carpetas, vhost, certificado, base y .env según el registro')
    .argument('[ref]', '<app>[@entorno] o <proyecto>[/<componente>][@entorno] (sin entorno: todos)')
    .option('--all', 'todas las apps del registro (al recuperar un servidor)')
    .option('--no-nginx', 'no toca vhosts ni certificados (útil al migrar)')
    .option('--takeover', 'usa la base y reemplaza el vhost que ya existían fuera de hangar (al pasar una app a hangar)')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .option('-y, --yes', 'no pide confirmación después de mostrar los cambios')
    .action(
      action(async (refText: string | undefined, opts: DryRun & { nginx?: boolean; all?: boolean; takeover?: boolean }, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { nginx?: boolean; all?: boolean; takeover?: boolean }>();
        if (Boolean(refText) === Boolean(g.all)) throw new InvalidInputError('indica una app o --all');
        const noNginx = g.nginx === false;
        const takeover = g.takeover === true;
        if (takeover && !refText) throw new InvalidInputError('--takeover se usa con una app, no con --all');
        const ctx = cliSys(g);
        const model = await loadConfig(ctx.sys.paths);
        return applyWithPreview(g, ctx, model, (sys, m) => (refText ? apply(sys, m, parseRef(refText), { noNginx, takeover }) : applyAll(sys, m, { noNginx })));
      }),
    );

  const env = program.command('env').description('Entornos de una app');
  env
    .command('list')
    .description('Lista los entornos con dominio, rama, release activa y estado')
    .argument('<app>')
    .action(
      action(async (app: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const model = await loadConfig(sys.paths);
        const rows = await envList(sys, model, parseRef(app).app);
        out.result(rows, () =>
          out.table(
            rows.map((r) => ({ ...r, protected: r.protected ? 'sí' : '' })),
            [
              { key: 'ref', label: 'ENTORNO' },
              { key: 'domain', label: 'DOMINIO' },
              { key: 'deploy', label: 'DEPLOY' },
              { key: 'port', label: 'PUERTO' },
              { key: 'current', label: 'RELEASE' },
              { key: 'status', label: 'ESTADO' },
              { key: 'protected', label: 'PROTEGIDO' },
            ],
          ),
        );
        return 0;
      }),
    );
  env
    .command('add')
    .description('Crea un entorno copiando la configuración de otro')
    .argument('<app>')
    .argument('<entorno>')
    .option('--from <entorno>', 'entorno de origen (por defecto prod)')
    .option('--domain <dominio...>', 'dominio (app sola) o <componente>=<dominio> (proyecto)')
    .option('--branch <rama>', 'despliega con cada push a esta rama (si no, deploy manual)')
    .option('--database <base>', 'nombre de la base (si no, se deduce)')
    .option('--copy-data', 'copia los datos del entorno de origen (anonimizados con data.sanitize)')
    .option('--no-sanitize', 'con --copy-data: no anonimiza (solo si los datos no son personales)')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .action(
      action(async (app: string, envName: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { from?: string; domain?: string[]; branch?: string; database?: string; copyData?: boolean; sanitize?: boolean }>();
        if (fromPanel() && g.sanitize === false) throw new ForbiddenError('el panel siempre anonimiza los datos copiados');
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const r = await envAdd(sys, model, parseRef(app).app, envName, {
          ...(g.from ? { from: g.from } : {}),
          ...(g.domain ? { domains: g.domain } : {}),
          ...(g.branch ? { branch: g.branch } : {}),
          ...(g.database ? { database: g.database } : {}),
        });
        if (g.copyData && !g.dryRun) {
          const cloned = await dbClone(sys, await loadConfig(sys.paths), { app: parseRef(app).app }, r.from, envName, { yes: true, noSanitize: g.sanitize === false });
          for (const c of cloned) out.info(`Datos copiados: ${c.from} → ${c.to}${c.sanitized ? ' (anonimizados)' : ''}`);
        }
        out.result(r, () => {
          const lines = [`Entorno creado: ${r.refs.join(', ')}`];
          if (r.copiedKeys.length > 0) lines.push(`Variables copiadas sin valor: ${r.copiedKeys.join(', ')}`, `Complétalas con hangar vars edit <ref> y luego corre hangar apply ${app}@${envName}.`);
          else lines.push(`Siguiente paso: hangar apply ${app}@${envName}`);
          return lines.join('\n');
        });
        return 0;
      }),
    );
  env
    .command('remove')
    .description('Respalda y elimina un entorno, sin tocar los demás')
    .argument('<ref>', '<app>@<entorno>')
    .option('-y, --yes', 'no pide confirmación')
    .option('--confirm <app>', 'confirmación para entornos protegidos')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { confirm?: string }>();
        const ref = parseEnvRef(refText);
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const conf = g.dryRun ? { confirm: ref.app } : await confirmation(g, `¿Respaldar y eliminar ${refText}?`);
        const r = await envRemove(sys, model, ref, conf);
        out.result(r, () => [`Eliminado: ${r.removed.join(', ')}`, ...r.backups.map((b) => `  respaldo: ${b}`)].join('\n'));
        return 0;
      }),
    );

  for (const [name, fn, desc] of [
    ['pause', pause, 'Detiene el entorno y muestra la página de mantenimiento'],
    ['resume', resume, 'Reactiva un entorno pausado'],
    ['restart', restart, 'Recarga el proceso de la API con sus variables actuales'],
  ] as const) {
    program
      .command(name)
      .description(desc)
      .argument('<ref>', '<app>@<entorno> o <proyecto>[/<componente>]@<entorno>')
      .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
      .action(
        action(async (refText: string, _o: unknown, cmd: Command) => {
          const { sys, out } = cliSys(cmd.optsWithGlobals<DryRun>());
          const model = await loadConfig(sys.paths);
          const r = await fn(sys, model, parseEnvRef(refText));
          out.result(r, () => actionsSummary(r));
          return 0;
        }),
      );
  }

  program
    .command('remove')
    .description('Respalda bases y .env de todos los entornos y borra la app')
    .argument('<app>')
    .option('--confirm <app>', 'nombre de la app, para confirmar')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .action(
      action(async (app: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { confirm?: string }>();
        const name = parseRef(app).app;
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        let typed = g.confirm ?? (g.dryRun ? name : undefined);
        if (!typed && !g.json && isInteractive()) {
          const units = getApp(model, name).units;
          out.info(`Se respaldarán y borrarán ${units.length} entornos: ${units.map((u) => u.ref).join(', ')}`);
          typed = await ask(`Escribe "${name}" para confirmar: `);
        }
        const r = await removeApp(sys, model, name, typed ? { confirm: typed } : {});
        out.result(r, () => [`Eliminada: ${name}`, ...r.backups.map((b) => `  respaldo: ${b}`)].join('\n'));
        return 0;
      }),
    );

  const vars = program.command('vars').description('Variables de entorno (.env) de una API');
  vars
    .command('list')
    .argument('<ref>', '<app>@<entorno>')
    .description('Lista las variables con los valores ocultos')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        const model = await loadConfig(sys.paths);
        const r = await varsList(sys, model, parseEnvRef(refText));
        out.result(r, () => {
          const t = out.table(r.vars, [
            { key: 'key', label: 'CLAVE' },
            { key: 'value', label: 'VALOR' },
            { key: 'source', label: 'ORIGEN' },
          ]);
          return r.registry.length > 0 ? `${t}\nDesde vars del registro (no secretas): ${r.registry.join(', ')}` : t;
        });
        return 0;
      }),
    );
  vars
    .command('set')
    .argument('<ref>', '<app>@<entorno>')
    .argument('<asignaciones...>', 'CLAVE=valor, o solo CLAVE con --stdin')
    .option('--stdin', 'lee el valor de la única CLAVE de la entrada estándar (no queda en el historial ni en los logs de sudo)')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Agrega o cambia variables y recarga la API')
    .action(
      action(async (refText: string, pairs: string[], _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { stdin?: boolean }>();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        if (g.stdin && (pairs.length !== 1 || pairs[0]?.includes('='))) throw new InvalidInputError('con --stdin indica una sola CLAVE, sin =valor');
        const assignments = g.stdin ? [`${pairs[0]}=${await readStdin()}`] : pairs;
        const r = await varsSet(sys, model, parseEnvRef(refText), assignments);
        out.result(r, () => (r.changed ? `Guardado: ${r.keys.join(', ')}${r.reloaded ? ' (API recargada)' : ''}` : 'Sin cambios.'));
        return 0;
      }),
    );
  vars
    .command('unset')
    .argument('<ref>', '<app>@<entorno>')
    .argument('<claves...>')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Quita variables y recarga la API')
    .action(
      action(async (refText: string, keys: string[], _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<DryRun>());
        const model = await loadConfig(sys.paths);
        const r = await varsUnset(sys, model, parseEnvRef(refText), keys);
        for (const k of r.missing) out.warn(`${k} no estaba definida`);
        out.result(r, () => (r.changed ? `Quitadas: ${keys.filter((k) => !r.missing.includes(k)).join(', ')}${r.reloaded ? ' (API recargada)' : ''}` : 'Sin cambios.'));
        return 0;
      }),
    );
  vars
    .command('edit')
    .argument('<ref>', '<app>@<entorno>')
    .description('Abre las variables propias en el editor ($EDITOR)')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<GlobalOptions>());
        if (!isInteractive()) throw new InvalidInputError('vars edit necesita una terminal; usa vars set y vars unset');
        const model = await loadConfig(sys.paths);
        const ref = parseEnvRef(refText);
        const text = await varsEditText(sys, model, ref);
        // Archivo temporal con secretos: carpeta propia 700 y archivo 600, se borra siempre.
        const dir = await mkdtemp(path.join(sys.paths.tmpDir, 'vars-'));
        const file = path.join(dir, '.env');
        try {
          await chmod(dir, 0o700);
          await writeFile(file, text, { mode: 0o600 });
          await openEditor(file);
          const edited = await readFile(file, 'utf8');
          const r = await varsEditSave(sys, model, ref, edited);
          out.result(r, () => (r.changed ? `Guardado${r.reloaded ? ' (API recargada)' : ''}.` : 'Sin cambios.'));
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
        return 0;
      }),
    );

  const project = program.command('project').description('Unir apps en un proyecto o separarlo');
  project
    .command('merge')
    .argument('<apps...>', 'apps a unir')
    .requiredOption('--as <proyecto>', 'nombre del proyecto')
    .option('--component <app=componente...>', 'nombre del componente de cada app (por defecto api o web)')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Convierte apps separadas en un proyecto sin perder releases ni datos')
    .action(
      action(async (apps: string[], _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { as: string; component?: string[] }>();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const r = await projectMerge(sys, model, apps.map((a) => parseRef(a).app), g.as, g.component ? { components: g.component } : {});
        out.result(r, () => r.moved.map((m) => `  ${m.from} → ${m.to}`).join('\n'));
        return 0;
      }),
    );
  project
    .command('split')
    .argument('<proyecto>')
    .option('--dry-run', 'muestra lo que cambiaría sin cambiar nada')
    .description('Separa un proyecto en apps (una por componente)')
    .action(
      action(async (name: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<DryRun>());
        const model = await loadConfig(sys.paths);
        const r = await projectSplit(sys, model, parseRef(name).app);
        out.result(r, () => r.moved.map((m) => `  ${m.from} → ${m.to}`).join('\n'));
        return 0;
      }),
    );

}
