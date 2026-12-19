/**
 * `hangar project merge <app> <app> --as <proyecto>` y `hangar project split <proyecto>` (plan 1.3).
 * Mueven carpetas y renombran procesos sin perder releases ni datos: las bases no cambian,
 * los certificados se reutilizan y los respaldos se mueven con la unidad.
 */
import path from 'node:path';
import { stringify } from 'yaml';
import { audited } from '../audit';
import { getApp, loadConfig, type ConfigModel } from '../config/load';
import { ENV_FIELDS, mergeLayers, RESERVED_COMPONENTS } from '../config/resolve';
import type { RawApp, RawComponent, RawProject, RawProjectEnv, ResolvedApp, ResolvedEnv } from '../config/types';
import { InvalidInputError } from '../errors';
import { ensureDir, exists, isDir, listDir, move, readLink, remove, symlinkAtomic } from '../fsx';
import { commitEtc } from '../gitconfig';
import { withEnvLock } from '../lock';
import { APPS_USER, assertComponent, assertName, RE, unitCertName, type EnvId } from '../naming';
import { deleteProcess } from '../pm2';
import { deleteRegistry, modelWithRegistry, readRegistryDoc, writeRegistry } from '../registry';
import { SCHEMA_VERSION } from '../schema-version';
import { updateState } from '../state';
import type { Sys } from '../sys';
import { idOf } from '../vars';
import { applyUnits } from './apply';

type Obj = Record<string, unknown>;

const UNIT_FIELDS = ['type', 'repo', 'node', 'healthcheck', 'spa', 'public_config_path', 'migrations', 'data'] as const;

function pick(o: Obj | null | undefined, keys: readonly string[]): Obj {
  const out: Obj = {};
  if (!o) return out;
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function omit(o: Obj | null | undefined, keys: readonly string[]): Obj {
  const out: Obj = {};
  if (!o) return out;
  for (const [k, v] of Object.entries(o)) if (!keys.includes(k)) out[k] = v;
  return out;
}

function header(kind: string): string {
  return `# Generado por hangar project ${kind}. Puedes editarlo como cualquier registro.\n`;
}

// ---------------------------------------------------------------------------
// Mover una unidad de carpeta
// ---------------------------------------------------------------------------

interface UnitMove {
  from: ResolvedEnv;
  to: ResolvedEnv;
}

/** Carpetas intermedias del destino (atravesables, no listables). */
async function ensureParents(sys: Sys, id: EnvId): Promise<void> {
  await ensureDir(sys, sys.paths.appDir(id.app), { mode: 0o711, owner: APPS_USER, group: APPS_USER });
  if (id.component) await ensureDir(sys, path.dirname(sys.paths.envDir(id)), { mode: 0o711, owner: APPS_USER, group: APPS_USER });
}

/**
 * Mueve la carpeta del entorno y deja un enlace en la ruta anterior, para que el proceso
 * y el vhost actuales sigan funcionando hasta que se apliquen los nuevos.
 */
async function moveUnit(sys: Sys, m: UnitMove): Promise<void> {
  const from = idOf(m.from);
  const to = idOf(m.to);
  const src = sys.paths.envDir(from);
  const dst = sys.paths.envDir(to);
  if (src === dst) return;
  if ((await exists(dst)) && !(await readLink(dst))) throw new InvalidInputError(`${dst} ya existe: no se puede mover ${m.from.ref}`);
  if (await isDir(src)) {
    await ensureParents(sys, to);
    await move(sys, src, dst);
    await symlinkAtomic(sys, dst, src);
  }
  // Respaldos de la unidad.
  const bsrc = sys.paths.backupEnvDir(from);
  const bdst = sys.paths.backupEnvDir(to);
  if (bsrc !== bdst && (await isDir(bsrc))) {
    await ensureDir(sys, path.dirname(bdst), { mode: 0o750, owner: 'root', group: 'hangar' });
    await move(sys, bsrc, bdst);
  }
  // Usuarios de basic_auth.
  if (m.from.vhost !== m.to.vhost) await move(sys, sys.paths.htpasswdFile(m.from.vhost), sys.paths.htpasswdFile(m.to.vhost));
}

/** Quita los enlaces de compatibilidad y las carpetas antiguas que quedaron vacías. */
async function cleanupOld(sys: Sys, moves: UnitMove[]): Promise<void> {
  const dirs = new Set<string>();
  for (const m of moves) {
    const from = idOf(m.from);
    const src = sys.paths.envDir(from);
    if (src === sys.paths.envDir(idOf(m.to))) continue;
    if (await readLink(src)) await remove(sys, src);
    if (m.from.component) dirs.add(path.dirname(src));
    dirs.add(sys.paths.appDir(m.from.app));
    const bparent = path.dirname(sys.paths.backupEnvDir(from));
    if (bparent !== path.dirname(sys.paths.backupEnvDir(idOf(m.to)))) dirs.add(bparent);
  }
  // Primero las más profundas.
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    if (!sys.dryRun && (await isDir(dir)) && (await listDir(dir)).length === 0) await remove(sys, dir, { recursive: true });
  }
}

/** Renombra la unidad en state.json conservando puerto, releases, historial y certificado. */
async function renameState(sys: Sys, moves: UnitMove[]): Promise<void> {
  await updateState(sys, (state) => {
    for (const m of moves) {
      if (m.from.vhost === m.to.vhost) {
        if (state.units[m.to.vhost]) state.units[m.to.vhost]!.ref = m.to.ref;
        continue;
      }
      const us = state.units[m.from.vhost];
      if (!us) continue;
      delete state.units[m.from.vhost];
      us.ref = m.to.ref;
      if (!us.cert_name && m.from.domain) {
        us.cert_name = unitCertName(m.from.vhost);
        us.cert_owned = true;
      }
      state.units[m.to.vhost] = us;
    }
  });
}

/** Mueve, reaplica y limpia. Las APIs se recrean en PM2 con el nombre y la carpeta nuevos. */
async function relocate(sys: Sys, model: ConfigModel, next: ConfigModel, moves: UnitMove[], writeRegistries: () => Promise<void>): Promise<void> {
  const locked = async (i: number): Promise<void> => {
    if (i === moves.length) {
      for (const m of moves) await moveUnit(sys, m);
      await renameState(sys, moves);
      await writeRegistries();
      const loaded = sys.dryRun ? next : await loadConfig(sys.paths);
      const replace = new Map(moves.filter((m) => m.from.vhost !== m.to.vhost && m.from.domain).map((m) => [m.to.vhost, m.from.vhost]));
      // APIs primero; cada una se detiene justo antes de arrancar con su configuración nueva.
      const ordered = [...moves].sort((a, b) => (a.to.type === b.to.type ? 0 : a.to.type === 'api' ? -1 : 1));
      for (const m of ordered) {
        const unit = getApp(loaded, m.to.app).units.find((u) => u.env === m.to.env && u.component === m.to.component)!;
        if (m.from.type === 'api') await deleteProcess(sys, m.from.vhost);
        await applyUnits(sys, loaded, [unit], { replaceVhosts: replace });
      }
      await cleanupOld(sys, moves);
      return;
    }
    const m = moves[i]!;
    await withEnvLock(sys, m.from.vhost, () => (m.to.vhost === m.from.vhost ? locked(i + 1) : withEnvLock(sys, m.to.vhost, () => locked(i + 1))));
  };
  void model;
  await locked(0);
}

// ---------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------

export interface MergeOptions {
  /** `app=componente` para elegir el nombre de cada componente. */
  components?: string[];
}

export interface ProjectReport {
  moved: { from: string; to: string }[];
  registries: string[];
}

/** Registro del proyecto a partir de los registros de las apps. */
export function mergeRegistries(name: string, apps: { raw: RawApp; component: string }[]): RawProject {
  const envs = apps.map((a) => Object.keys(a.raw.environments).sort().join(','));
  if (new Set(envs).size > 1) {
    throw new InvalidInputError(`las apps deben tener los mismos entornos para unirse (${apps.map((a, i) => `${a.raw.name}: ${envs[i]}`).join('; ')})`);
  }
  const components: Record<string, RawComponent> = {};
  for (const a of apps) {
    const raw = a.raw as unknown as Obj;
    components[a.component] = { ...(pick(raw, UNIT_FIELDS) as Obj), ...(pick(raw.defaults as Obj, ENV_FIELDS) as Obj) } as unknown as RawComponent;
  }
  const environments: Record<string, RawProjectEnv> = {};
  for (const env of Object.keys(apps[0]!.raw.environments)) {
    const block: RawProjectEnv = {};
    const domains: Record<string, string> = {};
    for (const a of apps) {
      const e = (a.raw.environments[env] ?? {}) as Obj;
      if (typeof e.domain === 'string') domains[a.component] = e.domain;
      const rest = omit(e, ['domain']);
      if (Object.keys(rest).length > 0) block[a.component] = rest;
    }
    if (Object.keys(domains).length > 0) block.domains = domains;
    environments[env] = block;
  }
  return { schema_version: SCHEMA_VERSION.app, name, components, environments };
}

export async function projectMerge(sys: Sys, model: ConfigModel, names: string[], as: string, opts: MergeOptions = {}): Promise<ProjectReport> {
  assertName(as, 'nombre de proyecto');
  if (names.length < 2) throw new InvalidInputError('indica al menos dos apps para unir');
  if (new Set(names).size !== names.length) throw new InvalidInputError('una app está repetida');
  if (model.apps.has(as) && !names.includes(as)) throw new InvalidInputError(`ya existe una app o proyecto llamado ${as}`);
  const chosen = new Map<string, string>();
  for (const c of opts.components ?? []) {
    const m = /^([^=]+)=(.+)$/.exec(c);
    if (!m) throw new InvalidInputError(`usa --component <app>=<componente> (recibí "${c}")`);
    const comp = assertComponent(m[2]!);
    if (RESERVED_COMPONENTS.includes(comp)) throw new InvalidInputError(`"${comp}" es un nombre reservado: elige otro nombre para el componente`);
    chosen.set(assertName(m[1]!), comp);
  }
  const apps: { app: ResolvedApp; raw: RawApp; component: string }[] = [];
  for (const n of names) {
    const app = getApp(model, n);
    if (app.isProject) throw new InvalidInputError(`${n} ya es un proyecto`);
    const raw = (await readRegistryDoc(sys, n)).toJSON() as RawApp;
    const component = chosen.get(n) ?? (raw.type === 'api' ? 'api' : 'web');
    apps.push({ app, raw, component });
  }
  const comps = apps.map((a) => a.component);
  if (new Set(comps).size !== comps.length) {
    throw new InvalidInputError(`dos apps quedarían con el mismo componente (${comps.join(', ')}): elige nombres con --component <app>=<componente>`);
  }

  const project = mergeRegistries(as, apps);
  const text = header('merge') + stringify(project);
  let next = model;
  for (const n of names) next = modelWithRegistry(next, n, null);
  next = modelWithRegistry(next, as, text);

  const moves: UnitMove[] = [];
  for (const a of apps) {
    for (const u of a.app.units) {
      const to = getApp(next, as).units.find((x) => x.env === u.env && x.component === a.component)!;
      if (to.domain !== u.domain || to.database !== u.database) {
        throw new InvalidInputError(`${u.ref} cambiaría de dominio o de base al unirse; revisa el registro`);
      }
      moves.push({ from: u, to });
    }
  }

  return audited(sys, 'project merge', { apps: names, as }, async () => {
    await relocate(sys, model, next, moves, async () => {
      await writeRegistry(sys, next, as, text);
      for (const n of names) if (n !== as) await deleteRegistry(sys, n);
    });
    await commitEtc(sys, `project merge ${names.join(' ')} --as ${as}`);
    return { moved: moves.map((m) => ({ from: m.from.ref, to: m.to.ref })), registries: [as] };
  });
}

// ---------------------------------------------------------------------------
// split
// ---------------------------------------------------------------------------

function hasReference(v: unknown): boolean {
  return JSON.stringify(v ?? null).includes('${');
}

function dropAutoCors(nginx: unknown): Obj | undefined {
  if (!nginx || typeof nginx !== 'object') return undefined;
  const n = { ...(nginx as Obj) };
  if (n.cors_origins === 'auto') delete n.cors_origins;
  return n;
}

/** Registro de cada componente como app sola. Las referencias y `cors_origins: auto` quedan resueltas. */
export function splitRegistry(raw: RawProject, app: ResolvedApp): Map<string, RawApp> {
  const out = new Map<string, RawApp>();
  for (const [c, comp] of Object.entries(raw.components)) {
    const compRaw = comp as unknown as Obj;
    const name = `${raw.name}-${c}`;
    const defaults = mergeLayers(raw.defaults as Obj | undefined, pick(compRaw, ENV_FIELDS));
    const autoCors = [raw.defaults?.nginx, comp.nginx].some((n) => (n as Obj | undefined)?.cors_origins === 'auto');
    const refsInDefaults = hasReference(defaults.vars) || hasReference(defaults.public_config);
    if (refsInDefaults) {
      delete defaults.vars;
      delete defaults.public_config;
    }
    if (defaults.nginx) defaults.nginx = dropAutoCors(defaults.nginx);
    const environments: Record<string, Obj> = {};
    for (const [env, eRaw] of Object.entries(raw.environments)) {
      const e = (eRaw ?? {}) as Obj;
      const u = app.units.find((x) => x.env === env && x.component === c)!;
      if (!u.domain) throw new InvalidInputError(`${u.ref} no tiene dominio propio (same-domain): asígnale uno con domains.${c} antes de separar el proyecto`);
      const shared = pick(e, ENV_FIELDS.filter((k) => k !== 'aliases' && !(k === 'database' && comp.type !== 'api')));
      const own = (e[c] ?? {}) as Obj;
      const block = mergeLayers(shared, own);
      block.domain = u.domain;
      if (u.aliases.length > 0) block.aliases = u.aliases;
      else delete block.aliases;
      if (refsInDefaults || hasReference(block.vars)) {
        if (Object.keys(u.vars).length > 0) block.vars = u.vars;
        else delete block.vars;
      }
      if (refsInDefaults || hasReference(block.public_config)) {
        if (u.public_config) block.public_config = u.public_config;
        else delete block.public_config;
      }
      const nginx = dropAutoCors(block.nginx);
      if (nginx) block.nginx = nginx;
      if (autoCors || (block.nginx as Obj | undefined)?.cors_origins === 'auto') {
        block.nginx = { ...((block.nginx as Obj | undefined) ?? {}), cors_origins: u.nginx.cors_origins };
      }
      if (block.nginx && Object.keys(block.nginx as Obj).length === 0) delete block.nginx;
      environments[env] = { domain: block.domain, ...omit(block, ['domain']) };
    }
    const cleanDefaults = Object.fromEntries(Object.entries(defaults).filter(([, v]) => v !== undefined && !(typeof v === 'object' && v !== null && Object.keys(v).length === 0)));
    out.set(name, {
      schema_version: SCHEMA_VERSION.app,
      name,
      ...(pick(compRaw, UNIT_FIELDS) as Obj),
      ...(Object.keys(cleanDefaults).length > 0 ? { defaults: cleanDefaults } : {}),
      environments,
    } as unknown as RawApp);
  }
  return out;
}

export async function projectSplit(sys: Sys, model: ConfigModel, name: string): Promise<ProjectReport> {
  const app = getApp(model, name);
  if (!app.isProject) throw new InvalidInputError(`${name} no es un proyecto`);
  const raw = (await readRegistryDoc(sys, name)).toJSON() as RawProject;
  const regs = splitRegistry(raw, app);
  for (const n of regs.keys()) {
    if (!RE.name.test(n)) throw new InvalidInputError(`el nombre ${n} es demasiado largo para una app`);
    if (model.apps.has(n)) throw new InvalidInputError(`ya existe una app llamada ${n}`);
  }
  let next = modelWithRegistry(model, name, null);
  const texts = new Map<string, string>();
  for (const [n, r] of regs) {
    const text = header('split') + stringify(r);
    texts.set(n, text);
    next = modelWithRegistry(next, n, text);
  }
  const moves: UnitMove[] = app.units.map((u) => {
    const to = getApp(next, `${name}-${u.component}`).units.find((x) => x.env === u.env)!;
    if (to.vhost !== u.vhost) throw new Error(`nombre inesperado ${to.vhost} para ${u.ref}`);
    return { from: u, to };
  });

  return audited(sys, 'project split', { project: name }, async () => {
    await relocate(sys, model, next, moves, async () => {
      for (const [n, text] of texts) await writeRegistry(sys, next, n, text);
      await deleteRegistry(sys, name);
    });
    await commitEtc(sys, `project split ${name}`);
    return { moved: moves.map((m) => ({ from: m.from.ref, to: m.to.ref })), registries: [...texts.keys()] };
  });
}
