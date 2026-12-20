/**
 * Ciclo de vida de los entornos (plan 1.3 y 1.10): pause, resume, restart,
 * env list/add/remove y remove de una app completa.
 */
import { removeAppKeys } from '../deploykeys';
import path from 'node:path';
import { isMap, isScalar, YAMLMap, type Document } from 'yaml';
import { audited } from '../audit';
import { certMode, deleteCertificate, existingCertificate } from '../certs';
import { findUnits, getApp, loadConfig, orderUnits, type ConfigModel } from '../config/load';
import type { ResolvedApp, ResolvedEnv } from '../config/types';
import { ForbiddenError, HangarError, InvalidInputError, NotFoundError } from '../errors';
import { ensureDir, exists, isDir, listDir, remove } from '../fsx';
import { commitEtc } from '../gitconfig';
import { withEnvLock } from '../lock';
import { assertName, RE, unitCertName, type Ref } from '../naming';
import { databaseExists, dropDatabase, dumpDatabase } from '../mysql';
import { applyNginxChanges, type NginxChange } from '../nginx/apply';
import { extraSnippetFile, renderVhost, type MountTarget } from '../nginx/vhost';
import { deleteProcess, pm2List, startOrReload, stopProcess, writeEcosystem } from '../pm2';
import { deleteRegistry, modelWithRegistry, readRegistryDoc, validateRegistryText, writeRegistry } from '../registry';
import { dropUnit, readState, unitState, updateState, type State } from '../state';
import type { Sys } from '../sys';
import { backupEnvFile, idOf, readEnvFile, setUserVar, userEntries, writeEnvFile } from '../vars';
import { applyUnits, extraChanges, type ApplyReport } from './apply';

// ---------------------------------------------------------------------------
// Confirmaciones (especificación 11)
// ---------------------------------------------------------------------------

export interface ConfirmOptions {
  /** El usuario ya confirmó (interactivo o --yes). */
  yes?: boolean;
  /** Nombre de la app, exigido en entornos protegidos. */
  confirm?: string;
}

/** Los comandos destructivos piden confirmación; en entornos protegidos, `--confirm <app>`. */
export function assertConfirmed(app: string, units: ResolvedEnv[], opts: ConfirmOptions, what: string): void {
  if (units.some((u) => u.protected)) {
    if (opts.confirm !== app) throw new ForbiddenError(`${what} afecta un entorno protegido: confirma con --confirm ${app}`);
    return;
  }
  if (!opts.yes && opts.confirm !== app) throw new ForbiddenError(`${what} necesita confirmación: responde la pregunta o usa --yes`);
}

// ---------------------------------------------------------------------------
// Vhost de una unidad sin reaplicar todo (pause / resume)
// ---------------------------------------------------------------------------

function isPaused(state: State, u: ResolvedEnv): boolean {
  return Boolean(state.units[u.vhost]?.paused) || !u.enabled;
}

/** Vuelve a escribir el vhost con el certificado que ya tiene (para pausar o reactivar). */
/** Cambios para volver a escribir el vhost de una unidad ya aplicada (sin aplicarlos). */
export async function vhostChanges(sys: Sys, model: ConfigModel, u: ResolvedEnv, state: State): Promise<NginxChange[] | undefined> {
  if (!u.domain) return undefined;
  const us = state.units[u.vhost];
  if (!(await exists(sys.paths.vhostFile(u.vhost)))) {
    sys.log.warn(`${u.ref} aún no tiene vhost: corre hangar apply ${u.ref}`);
    return undefined;
  }
  const mode = certMode(model.server);
  const cert = await existingCertificate(sys, { certName: unitCertName(u.vhost), domains: [u.domain, ...u.aliases], email: model.server.server.email, mode }, us?.cert_name);
  if (!cert) throw new HangarError(`${u.ref} no tiene un certificado válido: corre hangar apply ${u.ref}`);
  const mounts: MountTarget[] = u.apiMounts.map((m) => {
    const api = getApp(model, u.app).units.find((x) => x.env === u.env && x.component === m.component)!;
    const port = state.units[api.vhost]?.port;
    if (!port) throw new HangarError(`${api.ref} no tiene puerto asignado: corre hangar apply ${api.ref}`);
    return { unit: api, port, ...(isPaused(state, api) ? { paused: true } : {}) };
  });
  const port = us?.port;
  if (u.type === 'api' && !port) throw new HangarError(`${u.ref} no tiene puerto asignado: corre hangar apply ${u.ref}`);
  const content = await renderVhost(sys, { unit: u, cert: cert.paths, paused: isPaused(state, u), httpOnly: false, mounts, ...(port ? { port } : {}) });
  return [...(await extraChanges(sys, u)), { kind: 'file', file: sys.paths.vhostFile(u.vhost), content }];
}

export async function refreshVhost(sys: Sys, model: ConfigModel, u: ResolvedEnv, state: State): Promise<boolean> {
  const changes = await vhostChanges(sys, model, u, state);
  return changes ? applyNginxChanges(sys, changes) : false;
}

/** Web que sirve una API montada (same-domain). */
function hostOf(model: ConfigModel, u: ResolvedEnv): ResolvedEnv | undefined {
  if (!u.mountedAt) return undefined;
  return getApp(model, u.app).units.find((x) => x.env === u.env && x.component === u.mountedAt!.webComponent);
}

// ---------------------------------------------------------------------------
// pause / resume / restart
// ---------------------------------------------------------------------------

export interface UnitAction {
  ref: string;
  action: string;
}

/** `hangar pause <ref>@<env>`: página de mantenimiento y proceso detenido. */
export async function pause(sys: Sys, model: ConfigModel, ref: Ref & { env: string }): Promise<UnitAction[]> {
  const units = findUnits(model, ref);
  return audited(sys, 'pause', { ref: units.map((u) => u.ref).join(',') }, async () => {
    const out: UnitAction[] = [];
    // Primero las webs (mantenimiento visible), después se detienen las APIs.
    for (const u of [...units].reverse()) {
      await withEnvLock(sys, u.vhost, async () => {
        const state = await readState(sys);
        if (state.units[u.vhost]?.paused) {
          out.push({ ref: u.ref, action: 'ya estaba pausado' });
          return;
        }
        state.units[u.vhost] = { ...state.units[u.vhost], paused: true };
        await refreshVhost(sys, model, u, state);
        const host = hostOf(model, u);
        if (host) await refreshVhost(sys, model, host, state);
        if (u.type === 'api') await stopProcess(sys, u.vhost);
        await updateState(sys, (s) => {
          unitState(s, u.vhost).paused = true;
        });
        out.push({ ref: u.ref, action: 'pausado' });
      });
    }
    return out;
  });
}

/** `hangar resume <ref>@<env>`: arranca el proceso y vuelve a servir el sitio. */
export async function resume(sys: Sys, model: ConfigModel, ref: Ref & { env: string }): Promise<UnitAction[]> {
  const units = findUnits(model, ref);
  return audited(sys, 'resume', { ref: units.map((u) => u.ref).join(',') }, async () => {
    const out: UnitAction[] = [];
    for (const u of units) {
      if (!u.enabled) {
        out.push({ ref: u.ref, action: 'sigue pausado: tiene enabled: false en el registro' });
        continue;
      }
      await withEnvLock(sys, u.vhost, async () => {
        const state = await readState(sys);
        if (!state.units[u.vhost]?.paused) {
          out.push({ ref: u.ref, action: 'no estaba pausado' });
          return;
        }
        if (u.type === 'api' && (await isDir(sys.paths.currentLink(idOf(u))))) {
          await writeEcosystem(sys, u, sys.paths.currentLink(idOf(u)));
          await startOrReload(sys, u);
        }
        state.units[u.vhost] = { ...state.units[u.vhost], paused: false };
        await refreshVhost(sys, model, u, state);
        const host = hostOf(model, u);
        if (host) await refreshVhost(sys, model, host, state);
        await updateState(sys, (s) => {
          delete unitState(s, u.vhost).paused;
        });
        out.push({ ref: u.ref, action: 'reactivado' });
      });
    }
    return out;
  });
}

/** `hangar restart <ref>@<env>`: recarga el proceso con las variables actuales (sin cortes con 2+ instancias). */
export async function restart(sys: Sys, model: ConfigModel, ref: Ref & { env: string }): Promise<UnitAction[]> {
  const units = findUnits(model, ref);
  return audited(sys, 'restart', { ref: units.map((u) => u.ref).join(',') }, async () => {
    const out: UnitAction[] = [];
    const state = await readState(sys);
    for (const u of units) {
      if (u.type !== 'api') {
        out.push({ ref: u.ref, action: 'es una web: no tiene proceso' });
        continue;
      }
      if (isPaused(state, u)) {
        out.push({ ref: u.ref, action: 'está pausado: usa hangar resume' });
        continue;
      }
      if (!(await isDir(sys.paths.currentLink(idOf(u))))) {
        out.push({ ref: u.ref, action: 'aún no tiene deploy' });
        continue;
      }
      await withEnvLock(sys, u.vhost, async () => {
        await writeEcosystem(sys, u, sys.paths.currentLink(idOf(u)));
        await startOrReload(sys, u);
      });
      out.push({ ref: u.ref, action: 'recargado' });
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// Borrar unidades
// ---------------------------------------------------------------------------

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/**
 * Respalda y borra todo lo de una unidad: base (dump), .env (copia cifrada), vhost,
 * certificado propio, proceso PM2, base y usuarios (la base adoptada se conserva),
 * carpetas y estado. Los respaldos quedan en /var/backups/hangar.
 */
export async function removeUnit(sys: Sys, model: ConfigModel, u: ResolvedEnv): Promise<string[]> {
  const id = idOf(u);
  const state = await readState(sys);
  const us = state.units[u.vhost] ?? {};
  const kept: string[] = [];
  sys.log.step(`Eliminando ${u.ref}…`);

  // 1. Respaldos: si fallan, no se borra nada.
  const database = u.database ?? us.database;
  if (database && (await databaseExists(sys, database))) {
    const out = path.join(sys.paths.backupEnvDir(id), `removed-${stamp(sys.now())}.sql.gz`);
    await ensureDir(sys, path.dirname(path.dirname(out)), { mode: 0o750, owner: 'root', group: 'hangar' });
    await ensureDir(sys, path.dirname(out), { mode: 0o750, owner: 'root', group: 'hangar' });
    await dumpDatabase(sys, database, out);
    kept.push(out);
  }
  const envCopy = await backupEnvFile(sys, id, 'removed');
  if (envCopy) kept.push(envCopy);

  // 2. Nginx: vhost y enlace en una transacción.
  const changes: NginxChange[] = [
    { kind: 'link', link: sys.paths.vhostLink(u.vhost), target: null },
    { kind: 'file', file: sys.paths.vhostFile(u.vhost), content: null },
    { kind: 'file', file: extraSnippetFile(sys, u.vhost), content: null },
  ];
  await applyNginxChanges(sys, changes);

  // 3. Proceso, certificado, base y usuarios.
  if (u.type === 'api') await deleteProcess(sys, u.vhost);
  if (!us.cert_name || us.cert_owned) await deleteCertificate(sys, certMode(model.server), us.cert_name ?? unitCertName(u.vhost));
  if (database) {
    const adopted = us.db_adopted === true;
    if (adopted) sys.log.info(`La base ${database} existía antes de hangar: se conserva (solo se borran sus usuarios).`);
    await dropDatabase(sys, database, !adopted);
  }
  await remove(sys, sys.paths.htpasswdFile(u.vhost));

  // 4. Carpetas (y las intermedias que queden vacías).
  await remove(sys, sys.paths.envDir(id), { recursive: true });
  const chain: [string, string][] = u.component
    ? [
        [path.dirname(sys.paths.envDir(id)), u.component],
        [sys.paths.appDir(u.app), u.env],
      ]
    : [[sys.paths.appDir(u.app), u.env]];
  for (const [dir, child] of chain) {
    if (!(await isDir(dir))) continue;
    const rest = (await listDir(dir)).filter((n) => !(sys.dryRun && n === child));
    if (rest.length > 0) break;
    await remove(sys, dir, { recursive: true });
  }

  // 5. Estado.
  await updateState(sys, (s) => dropUnit(s, u.vhost));
  return kept;
}

async function dropLockFile(sys: Sys, vhost: string): Promise<void> {
  if (sys.dryRun) return;
  const file = path.join(sys.paths.locksDir, `${vhost}.lock`);
  await remove(sys, file);
}

export interface RemoveReport {
  removed: string[];
  backups: string[];
}

/** `hangar env remove <app>@<env>`: respalda y elimina un entorno (todos sus componentes). */
export async function envRemove(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, opts: ConfirmOptions): Promise<RemoveReport> {
  if (ref.component) throw new InvalidInputError('env remove actúa sobre el entorno completo: usa <app>@<entorno> o <proyecto>@<entorno>');
  const app = getApp(model, ref.app);
  const units = findUnits(model, ref);
  if (app.envNames.length === 1) throw new InvalidInputError(`${ref.env} es el único entorno de ${ref.app}: para borrar la app usa hangar remove ${ref.app}`);
  assertConfirmed(ref.app, units, opts, `Eliminar ${ref.app}@${ref.env}`);

  const doc = await readRegistryDoc(sys, ref.app);
  doc.deleteIn(['environments', ref.env]);
  const text = String(doc);
  validateRegistryText(model, ref.app, text);

  return audited(sys, 'env remove', { ref: `${ref.app}@${ref.env}` }, async () => {
    const backups: string[] = [];
    for (const u of [...units].reverse()) {
      backups.push(...(await withEnvLock(sys, u.vhost, () => removeUnit(sys, model, u))));
      await dropLockFile(sys, u.vhost);
    }
    await writeRegistry(sys, model, ref.app, text);
    await commitEtc(sys, `env remove ${ref.app}@${ref.env}`);
    return { removed: units.map((u) => u.ref), backups };
  });
}

/** `hangar remove <app>`: respalda bases y .env de todos los entornos y borra la app. Exige escribir el nombre. */
export async function removeApp(sys: Sys, model: ConfigModel, name: string, opts: ConfirmOptions): Promise<RemoveReport> {
  const app = getApp(model, name);
  if (opts.confirm !== name) throw new ForbiddenError(`para borrar ${name} escribe su nombre: --confirm ${name}`);
  return audited(sys, 'remove', { app: name }, async () => {
    const backups: string[] = [];
    // Webs antes que APIs en cada entorno.
    for (const u of [...orderUnits(app.units)].reverse()) {
      backups.push(...(await withEnvLock(sys, u.vhost, () => removeUnit(sys, model, u))));
      await dropLockFile(sys, u.vhost);
    }
    await remove(sys, sys.paths.appDir(name), { recursive: true });
    // Sus llaves de deploy dejan de servir (D-110): una app nueva con el mismo nombre tendrá otras.
    await removeAppKeys(sys, name);
    await deleteRegistry(sys, name);
    await commitEtc(sys, `remove ${name}`);
    return { removed: app.units.map((u) => u.ref), backups };
  });
}

// ---------------------------------------------------------------------------
// env list
// ---------------------------------------------------------------------------

export interface EnvRow {
  ref: string;
  env: string;
  domain?: string;
  url?: string;
  deploy: string;
  protected: boolean;
  port?: number;
  current?: string;
  status: string;
}

export async function envList(sys: Sys, model: ConfigModel, name: string): Promise<EnvRow[]> {
  const app = getApp(model, name);
  const state = await readState(sys);
  const procs = app.units.some((u) => u.type === 'api') ? await pm2List(sys) : [];
  return app.units.map((u) => {
    const us = state.units[u.vhost];
    let status: string;
    if (!us?.applied_at) status = 'sin aplicar';
    else if (isPaused(state, u)) status = 'pausado';
    else if (!us.current) status = 'sin deploy';
    else if (u.type === 'api') status = procs.find((p) => p.name === u.vhost)?.status ?? 'detenido';
    else status = 'online';
    return {
      ref: u.ref,
      env: u.env,
      ...(u.domain ? { domain: u.domain } : {}),
      ...(u.url ? { url: u.url } : {}),
      deploy: u.branch ? `rama ${u.branch}` : u.deploy === 'manual' ? 'manual' : 'auto',
      protected: u.protected,
      ...(us?.port ? { port: us.port } : {}),
      ...(us?.current ? { current: us.current } : {}),
      status,
    };
  });
}

// ---------------------------------------------------------------------------
// env add
// ---------------------------------------------------------------------------

export interface EnvAddOptions {
  from?: string;
  /** Dominio de la app (apps solas) o `componente=dominio` (proyectos sin base_domain). */
  domains?: string[];
  branch?: string;
  database?: string;
  /** Solo escribe el YAML (sin crear carpetas, base ni .env). */
  noApply?: boolean;
}

/**
 * Dominio del entorno nuevo a partir del de origen: cambia el prefijo del entorno
 * (`qa-api.tienda.cl` → `demo-api.tienda.cl`) o, si viene de prod, lo agrega.
 */
export function inferDomain(domain: string, from: string, to: string): string | undefined {
  const labels = domain.split('.');
  const first = labels[0]!;
  if (first === from) return [to, ...labels.slice(1)].join('.');
  if (first.startsWith(`${from}-`)) return [`${to}-${first.slice(from.length + 1)}`, ...labels.slice(1)].join('.');
  if (from === 'prod') return labels.length > 2 ? [`${to}-${first}`, ...labels.slice(1)].join('.') : `${to}.${domain}`;
  return undefined;
}

/** Base del entorno nuevo: `tienda_qa` → `tienda_demo`; `tienda` (prod) → `tienda_demo`. */
export function inferDatabase(database: string, from: string, to: string): string {
  const suffix = `_${from.replace(/-/g, '_')}`;
  const base = database.endsWith(suffix) ? database.slice(0, -suffix.length) : database;
  return `${base}_${to.replace(/-/g, '_')}`.slice(0, 64);
}

function cloneNode(doc: Document, value: unknown): unknown {
  return doc.createNode(value);
}

/** Bloque del entorno nuevo, copiado del de origen y ajustado. */
function buildEnvBlock(doc: Document, app: ResolvedApp, fromEnv: string, env: string, opts: EnvAddOptions): YAMLMap {
  const src = doc.getIn(['environments', fromEnv], true);
  const block = isMap(src) ? (cloneNode(doc, src.toJSON()) as YAMLMap) : new YAMLMap();
  const units = app.units.filter((u) => u.env === fromEnv);
  const domainArgs = new Map<string, string>();
  for (const d of opts.domains ?? []) {
    const m = /^([a-z][a-z0-9]{0,15})=(.+)$/.exec(d);
    if (app.isProject) {
      if (!m) throw new InvalidInputError(`en un proyecto usa --domain <componente>=<dominio> (recibí "${d}")`);
      domainArgs.set(m[1]!, m[2]!);
    } else domainArgs.set('', d);
  }
  for (const d of domainArgs.values()) if (!RE.hostname.test(d)) throw new InvalidInputError(`dominio inválido: ${d}`);

  // Campos que no se copian: deben ser propios de cada entorno.
  for (const key of ['domain', 'domains', 'aliases', 'port', 'protected', 'branch', 'deploy', 'database']) block.delete(key);
  for (const c of app.components) {
    const sub = block.get(c, true);
    if (isMap(sub)) for (const key of ['aliases', 'port', 'protected', 'branch', 'deploy', 'database']) sub.delete(key);
  }

  if (opts.branch) {
    if (!RE.branch.test(opts.branch)) throw new InvalidInputError(`rama inválida: ${opts.branch}`);
    block.set('branch', opts.branch);
  } else block.set('deploy', 'manual');

  if (!app.isProject) {
    const u = units[0]!;
    const domain = domainArgs.get('') ?? (u.domain ? inferDomain(u.domain, fromEnv, env) : undefined);
    if (!domain) throw new InvalidInputError(`no se pudo deducir el dominio de ${app.name}@${env}: indícalo con --domain`);
    block.set('domain', domain);
    if (u.database) block.set('database', opts.database ?? inferDatabase(u.database, fromEnv, env));
  } else {
    const domains = new YAMLMap();
    for (const u of units) {
      const explicit = domainArgs.get(u.component!);
      if (explicit) domains.set(u.component!, explicit);
      else if (u.domain && !isGeneratedDomain(doc, fromEnv, u)) {
        const d = inferDomain(u.domain, fromEnv, env);
        if (!d) throw new InvalidInputError(`no se pudo deducir el dominio de ${u.component}: usa --domain ${u.component}=<dominio>`);
        domains.set(u.component!, d);
      }
    }
    if (domains.items.length > 0) block.set('domains', domains);
    const dbUnits = units.filter((u) => u.database);
    if (dbUnits.length === 1) block.set('database', opts.database ?? inferDatabase(dbUnits[0]!.database!, fromEnv, env));
    else {
      for (const u of dbUnits) {
        const existing: unknown = block.get(u.component!, true);
        const sub = isMap(existing) ? existing : new YAMLMap();
        if (sub !== existing) block.set(u.component!, sub);
        sub.set('database', inferDatabase(u.database!, fromEnv, env));
      }
    }
  }
  return block;
}

/** El dominio del componente sale de base_domain (no está fijado en `domains`). */
function isGeneratedDomain(doc: Document, env: string, u: ResolvedEnv): boolean {
  if (!doc.get('base_domain')) return false;
  const fixed = doc.getIn(['environments', env, 'domains', u.component!], true);
  return !(isScalar(fixed) && fixed.value);
}

export interface EnvAddReport {
  refs: string[];
  from: string;
  apply?: ApplyReport;
  copiedKeys: string[];
}

/** `hangar env add <app> <env> [--from <env>]`. Crea el entorno en el YAML y prepara carpetas, base y .env. */
export async function envAdd(sys: Sys, model: ConfigModel, name: string, env: string, opts: EnvAddOptions = {}): Promise<EnvAddReport> {
  assertName(env, 'nombre de entorno');
  const app = getApp(model, name);
  if (app.envNames.includes(env)) throw new InvalidInputError(`${name} ya tiene el entorno ${env}`);
  const from = opts.from ?? (app.envNames.includes('prod') ? 'prod' : app.envNames[0]!);
  if (!app.envNames.includes(from)) throw new NotFoundError(`${name} no tiene el entorno ${from}`);

  const doc = await readRegistryDoc(sys, name);
  const block = buildEnvBlock(doc, app, from, env, opts);
  doc.setIn(['environments', env], block);
  const text = String(doc);
  validateRegistryText(model, name, text);

  return audited(sys, 'env add', { app: name, env, from, branch: opts.branch, domains: opts.domains }, async () => {
    await writeRegistry(sys, model, name, text);
    // En --dry-run el registro no se escribió: el modelo se arma en memoria.
    const next = sys.dryRun ? modelWithRegistry(model, name, text) : await loadConfig(sys.paths);
    const units = findUnits(next, { app: name, env });
    const report: EnvAddReport = { refs: units.map((u) => u.ref), from, copiedKeys: [] };
    if (!opts.noApply) {
      report.apply = await applyUnits(sys, next, units, { noNginx: true });
      // Claves de las variables propias del entorno de origen, con valor vacío (plan 1.5).
      for (const u of units.filter((x) => x.type === 'api')) {
        const src = app.units.find((x) => x.env === from && x.component === u.component);
        const srcEnv = src ? await readEnvFile(sys, idOf(src)) : undefined;
        if (!srcEnv) continue;
        let f = (await readEnvFile(sys, idOf(u))) ?? { generated: [], userLines: [] };
        const have = new Set(userEntries(f).map((e) => e.key));
        const keys = userEntries(srcEnv).map((e) => e.key).filter((k) => !have.has(k));
        for (const k of keys) f = setUserVar(f, k, '');
        if (keys.length > 0) {
          await writeEnvFile(sys, idOf(u), f);
          report.copiedKeys.push(...keys.map((k) => `${u.ref}:${k}`));
        }
      }
    }
    await commitEtc(sys, `env add ${name}@${env}`);
    return report;
  });
}

