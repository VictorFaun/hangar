import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import {
  apply,
  defaultApiDomain,
  defaultDatabase,
  InvalidInputError,
  loadConfig,
  modelWithRegistry,
  newApp,
  openEditor,
  previewNewApp,
  databaseConflict,
  freeDatabaseName,
  readState,
  previewRegistry,
  parseRef,
  registryText,
  renderNewApp,
  saveRegistryEdit,
  withSys,
  type ConfigModel,
  type NewAppSpec,
  type NewEnvSpec,
  type Sys,
} from '@hangar/core';
import { cliSys, readStdin } from '../context';
import { ask, confirm, isInteractive } from '../prompt';
import { action } from '../run';
import { applyWithPreview, type DryRun } from './apps';

interface NewOptions extends DryRun {
  type?: string;
  repo?: string;
  webRepo?: string;
  routing?: string;
  env?: string[];
  database?: string[];
  migrations?: string;
  migrationsCommand?: string;
  apply?: boolean;
  preview?: boolean;
}

/** `hangar edit --stdin`: el panel manda el registro completo; sin terminal ni editor. */
async function editFromStdin({ sys, out }: ReturnType<typeof cliSys>, app: string, g: DryRun & { apply?: boolean; preview?: boolean }): Promise<number> {
  await registryText(sys, app);
  const text = await readStdin();
  const model = await loadConfig(sys.paths);
  if (g.preview || g.dryRun) {
    const r = await previewRegistry(sys, model, app, text);
    out.result(r, () => (r.changes.length ? r.changes.map((c) => `  · ${c.action}: ${c.target}${c.diff ? `\n${c.diff}` : ''}`).join('\n') : 'Sin cambios.'));
    return 0;
  }
  if (!g.yes) throw new InvalidInputError('con --stdin usa --preview para ver los cambios o --yes para guardarlos');
  const saved = await saveRegistryEdit(sys, model, app, text);
  if (!saved.changed || g.apply === false) {
    out.result(saved, () => (saved.changed ? `Registro de ${app} guardado.` : 'Sin cambios.'));
    return 0;
  }
  const report = await apply(sys, await loadConfig(sys.paths), { app });
  out.result({ ...saved, report }, () => `Registro de ${app} guardado y aplicado.`);
  return 0;
}

/**
 * `<entorno>=<dominio>[:<rama>]`. Sin rama, el entorno es de deploy manual. En un proyecto,
 * `<entorno>=<web>[,<api>][:<rama>]`: sin dominio de API se usa api.<web>.
 */
export function parseEnvOption(text: string): NewEnvSpec {
  const m = /^([^=]+)=([^:,]+)(?:,([^:]+))?(?::(.+))?$/.exec(text);
  if (!m) throw new InvalidInputError(`--env inválido: "${text}" (usa <entorno>=<dominio>[:<rama>], por ejemplo prod=api.tienda.cl:main)`);
  return { name: m[1]!, domain: m[2]!, ...(m[3] ? { apiDomain: m[3] } : {}), ...(m[4] ? { branch: m[4] } : {}) };
}

/** `--database <entorno>=<base>`: la base de un entorno, si no se quiere la de por defecto. */
export function applyDatabaseOptions(environments: NewEnvSpec[], options: string[] = []): NewEnvSpec[] {
  const chosen = new Map<string, string>();
  for (const text of options) {
    const m = /^([^=]+)=(.+)$/.exec(text);
    if (!m) throw new InvalidInputError(`--database inválido: "${text}" (usa <entorno>=<base>, por ejemplo prod=tienda_web)`);
    if (!environments.some((e) => e.name === m[1])) throw new InvalidInputError(`--database ${text}: no hay un entorno ${m[1]} en --env`);
    chosen.set(m[1]!, m[2]!);
  }
  return environments.map((e) => (chosen.has(e.name) ? { ...e, database: chosen.get(e.name)! } : e));
}

/**
 * Asistente: si la base de un entorno ya existe en el servidor (o la usa otra app), lo avisa y pide
 * otro nombre hasta que haya uno libre (D-099). hangar no lo cambia por su cuenta.
 */
async function askFreeDatabases(sys: Sys, model: ConfigModel, spec: NewAppSpec): Promise<NewAppSpec> {
  if (spec.type === 'static') return spec;
  const state = await readState(sys);
  const taken = new Map<string, string>();
  const environments: NewEnvSpec[] = [];
  for (const e of spec.environments) {
    let database = e.database ?? defaultDatabase(spec.name, e.name);
    for (let why = await databaseConflict(sys, model, state, database, taken); why; why = await databaseConflict(sys, model, state, database, taken)) {
      const suggestion = await freeDatabaseName(sys, model, state, database, new Set(taken.keys()));
      console.error(`  ! La base ${database} no se puede usar (${why}): elige otro nombre para ${e.name}.`);
      database = (await ask(`  Base de datos de ${e.name} [${suggestion}]: `)).trim() || suggestion;
    }
    taken.set(database, e.name);
    environments.push(database === defaultDatabase(spec.name, e.name) && e.database === undefined ? e : { ...e, database });
  }
  return { ...spec, environments };
}

const TYPES = ['api', 'static', 'project'];
const ROUTINGS = ['subdomains', 'same-domain'];

const DEFAULT_BRANCH: Record<string, string> = { prod: 'main', qa: 'qa', dev: 'develop' };

/** Completa con preguntas lo que no vino en las opciones (solo con terminal). */
async function wizard(name: string, o: NewOptions): Promise<NewAppSpec> {
  const type = (o.type ?? ((await ask('Tipo (api, static o project = web + API) [api]: ')) || 'api')) as NewAppSpec['type'];
  const project = type === 'project';
  const repo = o.repo ?? (await ask(project ? 'Repo de la API (<owner>/<repo>): ' : 'Repo de GitHub (<owner>/<repo>): '));
  const webRepo = project ? (o.webRepo ?? ((await ask(`Repo de la web [${repo}]: `)) || repo)) : undefined;
  const routing = project ? ((o.routing ?? ((await ask('La API en su propio dominio (subdomains) o bajo /api de la web (same-domain) [subdomains]: ')) || 'subdomains')) as NewAppSpec['routing']) : undefined;
  const environments = applyDatabaseOptions((o.env ?? []).map(parseEnvOption), o.database);
  if (environments.length === 0) {
    const names = ((await ask('Entornos, separados por coma [prod,qa]: ')) || 'prod,qa').split(',').map((s) => s.trim()).filter(Boolean);
    for (const env of names) {
      const domain = await ask(project ? `  Dominio de la web en ${env}: ` : `  Dominio de ${env}: `);
      const apiDomain = project && routing !== 'same-domain' ? (await ask(`  Dominio de la API en ${env} [${defaultApiDomain(domain, env)}]: `)) || undefined : undefined;
      const suggested = DEFAULT_BRANCH[env] ?? '';
      const branch = await ask(`  Rama que despliega en ${env} (vacío: deploy manual)${suggested ? ` [${suggested}]` : ''}: `);
      const chosen = branch || suggested;
      environments.push({ name: env, domain, ...(apiDomain ? { apiDomain } : {}), ...(chosen && chosen !== '-' ? { branch: chosen } : {}) });
    }
  }
  let migrations = o.migrations as NewAppSpec['migrations'];
  let migrationsCommand = o.migrationsCommand;
  if ((type === 'api' || project) && !migrations) {
    migrations = ((await ask('Migraciones (none, sql o command) [none]: ')) || 'none') as NewAppSpec['migrations'];
    if (migrations === 'command' && !migrationsCommand) migrationsCommand = (await ask('  Comando de migraciones [npm run migrate]: ')) || 'npm run migrate';
  }
  return {
    name,
    type,
    repo,
    ...(webRepo && webRepo !== repo ? { webRepo } : {}),
    ...(routing ? { routing } : {}),
    environments,
    ...(migrations ? { migrations } : {}),
    ...(migrationsCommand ? { migrationsCommand } : {}),
  };
}

function specFromOptions(name: string, o: NewOptions): NewAppSpec {
  const missing = [!o.type && '--type', !o.repo && '--repo', !o.env?.length && '--env'].filter(Boolean);
  if (missing.length > 0) throw new InvalidInputError(`sin terminal hay que indicar ${missing.join(', ')}`);
  if (!TYPES.includes(o.type!)) throw new InvalidInputError(`--type inválido: ${o.type} (api, static o project)`);
  if (o.routing && !ROUTINGS.includes(o.routing)) throw new InvalidInputError(`--routing inválido: ${o.routing} (subdomains o same-domain)`);
  if (o.migrations && !['none', 'sql', 'command'].includes(o.migrations)) throw new InvalidInputError(`--migrations inválido: ${o.migrations} (none, sql o command)`);
  return {
    name,
    type: o.type as NewAppSpec['type'],
    repo: o.repo!,
    ...(o.webRepo ? { webRepo: o.webRepo } : {}),
    ...(o.routing ? { routing: o.routing as NewAppSpec['routing'] } : {}),
    environments: applyDatabaseOptions(o.env!.map(parseEnvOption), o.database),
    ...(o.migrations ? { migrations: o.migrations as NewAppSpec['migrations'] } : {}),
    ...(o.migrationsCommand ? { migrationsCommand: o.migrationsCommand } : {}),
  };
}

export function registerRegistryCommands(program: Command): void {
  program
    .command('new')
    .description('Crea el registro de una app sola o de un proyecto web + API (pregunta tipo, repo y entornos)')
    .argument('<app>', 'nombre de la app (minúsculas, números y guiones)')
    .option('--type <tipo>', 'api, static o project (web + API)')
    .option('--repo <owner/repo>', 'repo de GitHub que puede desplegar (en un proyecto, el de la API)')
    .option('--web-repo <owner/repo>', 'proyecto: repo de la web (por defecto el mismo de --repo)')
    .option('--routing <modo>', 'proyecto: subdomains (la API en su dominio, por defecto) o same-domain (bajo /api de la web)')
    .option('--env <entornos...>', 'entornos como entorno=dominio[:rama]; sin rama, deploy manual (por ejemplo prod=api.tienda.cl:main; en un proyecto prod=tienda.cl,api.tienda.cl:main)')
    .option('--database <entornos...>', 'api o proyecto: base de un entorno como entorno=base, si no quieres la de por defecto o ya existe (por ejemplo prod=tienda_web)')
    .option('--migrations <modo>', 'api o proyecto: none, sql o command')
    .option('--migrations-command <comando>', 'con --migrations command, por ejemplo "npm run migrate"')
    .option('--apply', 'aplica la app después de crear el registro')
    .option('--preview', 'muestra el registro, los cambios que haría apply y el estado del DNS, sin escribir nada')
    .option('--dry-run', 'muestra el registro sin escribirlo')
    .option('-y, --yes', 'no pide confirmación')
    .action(
      action(async (name: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<NewOptions>();
        const ctx = cliSys(g);
        const { sys, out } = ctx;
        const interactive = !g.json && isInteractive();
        if (g.preview) {
          const r = await previewNewApp(sys, await loadConfig(sys.paths), specFromOptions(name, g));
          out.result(r, () => [r.text, ...r.changes.map((c) => `  · ${c.action}: ${c.target}`), ...r.dns.filter((d) => !d.ok).map((d) => `  ! ${d.domain} no apunta a este servidor`)].join('\n'));
          return 0;
        }
        const model0 = await loadConfig(sys.paths);
        const spec = interactive ? await askFreeDatabases(sys, model0, await wizard(name, g)) : specFromOptions(name, g);
        const text = renderNewApp(spec);
        if (interactive && !g.yes && !g.dryRun) {
          out.info(`\n${text}`);
          if (!(await confirm(`¿Crear ${sys.paths.appFile(name)}?`))) {
            out.info('Cancelado.');
            return 0;
          }
        }
        const model = await loadConfig(sys.paths);
        const r = await newApp(sys, model, spec);
        if (g.json && !g.dryRun) {
          // Un solo documento JSON: el registro creado y, con --apply, el resultado de apply.
          const report = g.apply ? await apply(sys, await loadConfig(sys.paths), parseRef(name)) : undefined;
          out.result({ ...r, ...(report ? { report } : {}) }, () => r.file);
          return 0;
        }
        out.result(r, () =>
          [
            g.dryRun ? `Se escribiría ${r.file}:\n\n${r.text}` : `Registro creado: ${r.file}`,
            ...(spec.type !== 'static' ? [`Bases: ${spec.environments.map((e: NewEnvSpec) => `${e.name}=${e.database ?? defaultDatabase(name, e.name)}`).join(', ')}`] : []),
            '',
            'Siguientes pasos:',
            `  1. Apunta el DNS de cada dominio a este servidor.`,
            `  2. hangar apply ${name}`,
            `  3. hangar ci setup ${name}   (secrets, environments y el workflow del repo)`,
          ].join('\n'),
        );
        if (g.dryRun) return 0;
        const wantsApply = g.apply ?? (interactive && (await confirm(`¿Aplicar ${name} ahora? (necesita los DNS apuntando aquí para el certificado)`)));
        if (!wantsApply) return 0;
        const next = await loadConfig(sys.paths);
        return applyWithPreview(g, ctx, next, (s, m) => apply(s, m, parseRef(name)));
      }),
    );

  program
    .command('edit')
    .description('Abre el registro de una app en el editor, lo valida y aplica los cambios')
    .argument('<app>', 'app o proyecto')
    .option('--no-apply', 'solo guarda el registro, sin aplicar')
    .option('--dry-run', 'valida y muestra lo que cambiaría sin guardar')
    .option('-y, --yes', 'aplica sin pedir confirmación')
    .option('--print', 'muestra el registro actual')
    .option('--stdin', 'lee el registro nuevo de la entrada estándar (con --preview o --yes)')
    .option('--preview', 'con --stdin: muestra lo que cambiaría, sin guardar')
    .action(
      action(async (name: string, _o: unknown, cmd: Command) => {
        const g = cmd.optsWithGlobals<DryRun & { apply?: boolean; print?: boolean; stdin?: boolean; preview?: boolean }>();
        const ctx = cliSys(g);
        const { sys, out } = ctx;
        if (g.print) {
          const app = parseRef(name).app;
          const text = await registryText(sys, app);
          out.result({ app, text }, () => text);
          return 0;
        }
        if (g.stdin) return editFromStdin(ctx, parseRef(name).app, g);
        if (!isInteractive()) throw new InvalidInputError('edit necesita una terminal; edita /etc/hangar/apps/<app>.yml y corre hangar validate y hangar apply');
        const app = parseRef(name).app;
        const original = await registryText(sys, app);
        // El registro no tiene secretos, pero se edita en una carpeta propia que se borra siempre.
        const dir = await mkdtemp(path.join(sys.paths.tmpDir, 'edit-'));
        const file = path.join(dir, `${app}.yml`);
        try {
          await writeFile(file, original, { mode: 0o600 });
          for (;;) {
            await openEditor(file);
            const text = await readFile(file, 'utf8');
            const model = await loadConfig(sys.paths);
            try {
              const r = await saveRegistryEdit(sys, model, app, text);
              if (!r.changed) {
                out.info('Sin cambios.');
                return 0;
              }
              out.info(g.dryRun ? 'El registro es válido (no se guardó: --dry-run).' : `Registro de ${app} guardado.`);
              if (g.apply === false) {
                out.info(`Aplica cuando quieras con: hangar apply ${app}`);
                return 0;
              }
              const next = g.dryRun ? modelWithRegistry(model, app, text) : await loadConfig(sys.paths);
              const s = g.dryRun ? withSys(sys, { dryRun: true }) : sys;
              return await applyWithPreview(g, { sys: s, out }, next, (x, m) => apply(x, m, { app }));
            } catch (e) {
              if (!(e instanceof InvalidInputError)) throw e;
              out.warn(e.message);
              if (!(await confirm('¿Volver a abrir el editor para corregirlo?'))) {
                out.info('No se guardó nada.');
                return 1;
              }
            }
          }
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
    );
}
