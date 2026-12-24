import type { Command } from 'commander';
import {
  dbBackup,
  dbClone,
  dbReset,
  dbRestore,
  ForbiddenError,
  InvalidInputError,
  loadConfig,
  migrate,
  migrateStatus,
  parseEnvRef,
  parseRef,
  reexecAsApps,
  scheduledResets,
  shouldReexecAsApps,
  type ConfirmData,
} from '@hangar/core';
import { cliSys, fromPanel, type GlobalOptions } from '../context';
import { ask, confirm, isInteractive } from '../prompt';
import { action } from '../run';

interface Opts extends GlobalOptions {
  dryRun?: boolean;
  yes?: boolean;
  confirm?: string;
}

/** Confirmación de comandos que reemplazan o borran datos: --yes (más --confirm <app> si es protegido), o interactiva. */
export async function confirmData(g: Opts, app: string, question: string, isProtected: () => Promise<boolean>): Promise<ConfirmData> {
  if (g.yes) return { yes: true, ...(g.confirm ? { confirm: g.confirm } : {}) };
  if (g.json || !isInteractive()) return g.confirm ? { confirm: g.confirm } : {};
  if (!(await confirm(question))) return {};
  if (await isProtected()) return { yes: true, confirm: await ask(`Entorno protegido: escribe "${app}" para confirmar: `) };
  return { yes: true };
}

export function registerDbCommands(program: Command): void {
  program
    .command('migrate')
    .description('Muestra o aplica las migraciones pendientes, con backup previo')
    .argument('<ref>', '<app>@<entorno> o <proyecto>/<componente>@<entorno>')
    .option('--status', 'solo muestra el estado')
    .option('--release <release>', 'release a usar (por defecto, la más nueva subida)')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { status?: boolean; release?: string }>();
        if (!g.status && shouldReexecAsApps()) return reexecAsApps();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const ref = parseEnvRef(refText);
        if (g.status) {
          const s = await migrateStatus(sys, model, ref, g.release);
          out.result(s, () => {
            const lines = [`Release ${s.release}${s.active ? ' (activa)' : ' (sin activar)'} · herramienta: ${s.tool}`];
            if (s.unknown) lines.push(s.output ?? 'tool: command sin status_command: no se puede saber qué está pendiente.');
            else {
              lines.push(...s.applied.map((a) => `  ✓ ${a.name}  ${a.applied_at ?? ''}`));
              lines.push(...s.pending.map((p) => `  · ${p}  (pendiente)`));
              if (s.pending.length === 0) lines.push('  Sin migraciones pendientes.');
            }
            return lines.join('\n');
          });
          return 0;
        }
        const r = await migrate(sys, model, ref, g.release);
        out.result(r, () =>
          [r.ran.length ? `Aplicadas: ${r.ran.join(', ')}` : 'Sin migraciones pendientes.', ...(r.snapshot ? [`Snapshot previo: ${r.snapshot}`] : []), ...(r.activated ? [`Release ${r.release} activada.`] : [])].join('\n'),
        );
        return 0;
      }),
    );

  const db = program.command('db').description('Base de datos de un entorno');
  db.command('backup')
    .argument('<ref>', '<app>@<entorno>')
    .description('Dump de la base del entorno (queda en snapshots/)')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const { sys, out } = cliSys(cmd.optsWithGlobals<Opts>());
        const r = await dbBackup(sys, await loadConfig(sys.paths), parseEnvRef(refText));
        out.result(r, () => `Respaldo: ${r.file}`);
        return 0;
      }),
    );
  db.command('restore')
    .argument('<ref>', '<app>@<entorno>')
    .requiredOption('--snapshot <nombre>', 'respaldo a restaurar (de snapshots/, daily/ o weekly/)')
    .option('-y, --yes', 'no pide confirmación')
    .option('--confirm <app>', 'confirmación para entornos protegidos')
    .description('Restaura la base del entorno desde un respaldo')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { snapshot: string }>();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const ref = parseEnvRef(refText);
        const c = await confirmData(g, ref.app, `¿Reemplazar los datos de ${refText} con ${g.snapshot}?`, async () => model.apps.get(ref.app)?.units.some((u) => u.env === ref.env && u.protected) ?? false);
        const r = await dbRestore(sys, model, ref, g.snapshot, c);
        out.result(r, () => `Restaurado ${r.restored} en ${r.ref}. Copia previa: ${r.safety}`);
        return 0;
      }),
    );
  db.command('clone')
    .argument('<app>', '<app> o <proyecto>[/<componente>]')
    .requiredOption('--from <entorno>')
    .requiredOption('--to <entorno>')
    .option('--no-sanitize', 'no anonimiza (solo si los datos no son personales)')
    .option('-y, --yes', 'no pide confirmación')
    .option('--confirm <app>', 'confirmación para destinos protegidos')
    .description('Copia los datos de un entorno a otro y corre data.sanitize')
    .action(
      action(async (refText: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { from: string; to: string; sanitize?: boolean }>();
        const ref = parseRef(refText);
        if (ref.env) throw new InvalidInputError('db clone recibe la app sin entorno: usa --from y --to');
        if (fromPanel() && g.sanitize === false) throw new ForbiddenError('el panel siempre anonimiza los datos copiados');
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        const c = await confirmData(g, ref.app, `¿Reemplazar los datos de ${ref.app}@${g.to} con los de ${g.from}?`, async () => model.apps.get(ref.app)?.units.some((u) => u.env === g.to && u.protected) ?? false);
        const r = await dbClone(sys, model, ref, g.from, g.to, { ...c, noSanitize: g.sanitize === false });
        out.result(r, () => r.map((x) => `${x.from} → ${x.to}${x.sanitized ? ' (anonimizado)' : ' (sin anonimizar)'}`).join('\n'));
        return 0;
      }),
    );
  db.command('reset')
    .argument('[ref]', '<app>@<entorno>')
    .option('--scheduled', 'resetea los entornos con reset: daily o weekly (cron)')
    .option('-y, --yes', 'no pide confirmación')
    .option('--confirm <app>', 'confirmación para entornos protegidos')
    .description('Vacía la base, aplica las migraciones y carga los datos de ejemplo')
    .action(
      action(async (refText: string | undefined, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<Opts & { scheduled?: boolean }>();
        const { sys, out } = cliSys(g);
        const model = await loadConfig(sys.paths);
        if (g.scheduled) {
          const r = await scheduledResets(sys, model);
          out.result(r, () => (r.length ? r.map((x) => `${x.ref}: ${x.ok ? 'reseteado' : `error: ${x.message}`}`).join('\n') : 'Ningún entorno con reset programado para hoy.'));
          return r.some((x) => !x.ok) ? 1 : 0;
        }
        if (!refText) throw new InvalidInputError('indica <app>@<entorno> o usa --scheduled');
        const ref = parseEnvRef(refText);
        // Plan 2.3: el panel no resetea entornos protegidos, aunque se salte panel-api.
        if (fromPanel() && (g as { confirm?: string }).confirm !== undefined) throw new ForbiddenError('el panel no puede resetear la base de un entorno protegido');
        const c = await confirmData(g, ref.app, `¿Vaciar y recargar la base de ${refText}?`, async () => model.apps.get(ref.app)?.units.some((u) => u.env === ref.env && u.protected) ?? false);
        const r = await dbReset(sys, model, ref, c);
        out.result(r, () => `${r.ref}: base reseteada${r.migrations.length ? `, migraciones: ${r.migrations.join(', ')}` : ''}${r.seeded ? ', datos de ejemplo cargados' : ''}.`);
        return 0;
      }),
    );
}
