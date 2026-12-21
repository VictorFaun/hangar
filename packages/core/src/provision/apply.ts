/**
 * `hangar apply` (plan 1.3): deja cada entorno como dice el registro. Es idempotente:
 * un segundo apply sin cambios en el YAML no cambia nada.
 *
 * Orden por unidad: puertos → DNS → carpetas → base y usuarios → .env y .env.migrate →
 * vhost HTTP → certificado → vhost HTTPS → PM2 → state.json.
 */
import path from 'node:path';
import { audited } from '../audit';
import { certMode, ensureCertificate, existingCertificate, findExistingCert, certPaths, type CertPaths, type CertRequest } from '../certs';
import { orderUnits, getApp, findUnits, portRange, type ConfigModel } from '../config/load';
import type { ResolvedEnv } from '../config/types';
import { checkDomains, dnsAdvice, dnsCheckEnabled } from '../dns';
import { HangarError } from '../errors';
import { ensureDir, exists, isDir, listDir, readLink, readText, writeFile } from '../fsx';
import { commitEtc } from '../gitconfig';
import { withEnvLock } from '../lock';
import { dbAppUser, dbMigUser, formatRef, unitCertName, type Ref } from '../naming';
import { applyNginxChanges, type NginxChange } from '../nginx/apply';
import { limitZones, renderGlobalConf, type LimitZone } from '../nginx/global';
import { extraSnippetFile, renderVhost, type MountTarget } from '../nginx/vhost';
import { ensureDatabase, setUserPassword } from '../mysql';
import { databaseOwned, foreignAppDir, foreignDatabase, suggestAppName } from '../ownership';
import { APPS_USER, pm2List, startOrReload, writeEcosystem } from '../pm2';
import { allocatePort, readState, unitState, updateState, type State } from '../state';
import { query, type Sys } from '../sys';
import { generatedBlock, idOf, migrateEnvContent, readEnvFile, readMigrateEnv, randomPassword, serializeEnvFile, backupEnvFile, type EnvFile } from '../vars';

export interface ApplyOptions {
  /** No toca vhosts ni certificados (útil al migrar una app que ya funciona). */
  noNginx?: boolean;
  /**
   * Usa lo que ya existía fuera de hangar (D-099): la base de MySQL del registro y los vhosts que
   * sirven sus dominios. Sin esta opción, apply se detiene en vez de tocarlos. Es para pasar a
   * hangar una app que ya corría en el servidor (plan 1.8).
   */
  takeover?: boolean;
  /** Vhosts anteriores que el nuevo reemplaza en la misma transacción (project merge): nuevo → anterior. */
  replaceVhosts?: Map<string, string>;
}

export interface UnitReport {
  ref: string;
  vhost: string;
  type: 'api' | 'static';
  domain?: string;
  port?: number;
  database?: { name: string; created: boolean; adopted: boolean };
  cert?: { name: string; action: string };
  legacy: string[];
  pm2: 'reloaded' | 'registered' | 'none';
  paused: boolean;
  changed: boolean;
}

export interface ApplyReport {
  units: UnitReport[];
  changed: boolean;
}

/** Unidades de una referencia para apply: sin entorno, todos; primero las APIs. */
export function selectUnits(model: ConfigModel, ref: Ref): ResolvedEnv[] {
  if (ref.env) return findUnits(model, ref);
  const app = getApp(model, ref.app);
  const units = app.units.filter((u) => ref.component === undefined || u.component === ref.component);
  return orderUnits(units);
}

/** Puertos TCP en escucha (`ss -ltnH`). Vacío si `ss` no está. */
export async function listeningPorts(sys: Sys): Promise<Set<number>> {
  const r = await query(sys, 'ss', ['-ltnH']);
  const out = new Set<number>();
  if (r.exitCode !== 0) return out;
  for (const line of r.stdout.split('\n')) {
    const local = line.trim().split(/\s+/)[3];
    const m = local ? /:(\d+)$/.exec(local) : null;
    if (m) out.add(Number(m[1]));
  }
  return out;
}

/** Unidades cuyo puerto hace falta: las APIs elegidas y las APIs montadas bajo las webs elegidas. */
function unitsNeedingPorts(model: ConfigModel, units: ResolvedEnv[]): ResolvedEnv[] {
  const out = new Map<string, ResolvedEnv>();
  for (const u of units) {
    if (u.type === 'api') out.set(u.vhost, u);
    for (const m of u.apiMounts) {
      const api = getApp(model, u.app).units.find((x) => x.env === u.env && x.component === m.component);
      if (api) out.set(api.vhost, api);
    }
  }
  return [...out.values()];
}

/** Asigna puertos (especificación 4) y devuelve el mapa vhost → puerto. */
export async function assignPorts(sys: Sys, model: ConfigModel, units: ResolvedEnv[]): Promise<Map<string, number>> {
  const need = unitsNeedingPorts(model, units);
  const ports = new Map<string, number>();
  if (need.length === 0) return ports;
  const fixed = new Set<number>();
  for (const app of model.apps.values()) for (const u of app.units) if (u.type === 'api' && typeof u.port === 'number') fixed.add(u.port);
  const listening = await listeningPorts(sys);
  await updateState(sys, (state) => {
    for (const p of Object.values(state.units)) if (p.port) listening.delete(p.port);
    for (const u of need) {
      const own = new Set(fixed);
      if (typeof u.port === 'number') own.delete(u.port);
      ports.set(u.vhost, allocatePort(state, u.vhost, u.port, portRange(model.server), own, listening));
      unitState(state, u.vhost).ref = u.ref;
    }
  });
  return ports;
}

// ---------------------------------------------------------------------------
// Carpetas
// ---------------------------------------------------------------------------

/** Carpetas de un entorno (especificación 1). Las webs dan lectura al grupo www-data. */
export async function ensureUnitDirs(sys: Sys, u: ResolvedEnv): Promise<boolean> {
  const id = idOf(u);
  const p = sys.paths;
  const group = u.type === 'static' ? 'www-data' : APPS_USER;
  let changed = false;
  // Carpetas intermedias: se pueden atravesar pero no listar.
  changed = (await ensureDir(sys, p.appDir(u.app), { mode: 0o711, owner: APPS_USER, group: APPS_USER })) || changed;
  if (u.component) changed = (await ensureDir(sys, path.dirname(p.envDir(id)), { mode: 0o711, owner: APPS_USER, group: APPS_USER })) || changed;
  changed = (await ensureDir(sys, p.envDir(id), { mode: 0o750, owner: APPS_USER, group })) || changed;
  changed = (await ensureDir(sys, p.releasesDir(id), { mode: 0o750, owner: APPS_USER, group })) || changed;
  changed = (await ensureDir(sys, p.sharedDir(id), { mode: 0o750, owner: APPS_USER, group: APPS_USER })) || changed;
  changed = (await ensureDir(sys, p.logsDir(id), { mode: 0o750, owner: APPS_USER, group: APPS_USER })) || changed;
  for (const rel of u.shared_dirs) {
    // Carpetas compartidas (D-117) y sus intermedias, de apps; lo que ya tienen adentro no se toca.
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) {
      changed = (await ensureDir(sys, path.join(p.sharedDir(id), ...parts.slice(0, i)), { mode: 0o750, owner: APPS_USER, group: APPS_USER })) || changed;
    }
  }
  if (u.type === 'api') {
    // Respaldos: la carpeta del entorno es root:hangar (apps entra a snapshots/ al migrar).
    changed = (await ensureDir(sys, path.dirname(p.backupEnvDir(id)), { mode: 0o750, owner: 'root', group: 'hangar' })) || changed;
    changed = (await ensureDir(sys, p.backupEnvDir(id), { mode: 0o750, owner: 'root', group: 'hangar' })) || changed;
    for (const dir of [p.backupDailyDir(id), p.backupWeeklyDir(id), p.envBackupsDir(id)]) {
      changed = (await ensureDir(sys, dir, { mode: 0o700, owner: 'root', group: 'root' })) || changed;
    }
    changed = (await ensureDir(sys, p.snapshotsDir(id), { mode: 0o700, owner: APPS_USER, group: APPS_USER })) || changed;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Base de datos y .env
// ---------------------------------------------------------------------------

interface DbResult {
  created: boolean;
  adopted: boolean;
  changed: boolean;
}

/**
 * Base, usuarios, .env y .env.migrate de una API. Conserva las contraseñas existentes;
 * si los usuarios ya existían pero el .env no tiene contraseña, se les fija una nueva.
 */
async function ensureEnvFiles(sys: Sys, u: ResolvedEnv, port: number, ctx: { state: State; takeover: boolean }): Promise<{ db?: DbResult; changed: boolean }> {
  const id = idOf(u);
  const current = await readEnvFile(sys, id);
  const migrate = await readMigrateEnv(sys, id);
  const oldPassword = current?.generated.find((e) => e.key === 'DB_PASSWORD')?.value;
  let db: DbResult | undefined;
  let appPassword = oldPassword && current?.generated.find((e) => e.key === 'DB_NAME')?.value === u.database ? oldPassword : undefined;
  let changed = false;

  if (u.database) {
    let migPassword = migrate?.DB_NAME === u.database ? migrate.DB_PASSWORD : undefined;
    const newApp = appPassword === undefined;
    const newMig = migPassword === undefined;
    appPassword ??= randomPassword();
    migPassword ??= randomPassword();
    await checkForeignDatabase(sys, u, ctx.state, ctx.takeover);
    const prov = await ensureDatabase(sys, u.database, appPassword, migPassword);
    // Se anota de inmediato: si apply se corta más adelante, la base ya consta como de hangar.
    if (!sys.dryRun && !databaseOwned(ctx.state, u.database)) {
      const database = u.database;
      await updateState(sys, (s) => {
        const us = unitState(s, u.vhost);
        us.ref = u.ref;
        us.database = database;
        us.db_adopted = prov.adopted;
      });
    }
    const created = new Set(prov.createdUsers.map((x) => x.split('@')[0]));
    // Usuarios que ya existían sin contraseña conocida: se alinean con el .env nuevo.
    if (newApp && !created.has(dbAppUser(u.database))) await setUserPassword(sys, dbAppUser(u.database), appPassword);
    if (newMig && !created.has(dbMigUser(u.database))) await setUserPassword(sys, dbMigUser(u.database), migPassword);
    db = { created: prov.createdDatabase, adopted: prov.adopted, changed: prov.createdUsers.length > 0 || prov.createdDatabase || newApp || newMig };
    changed = db.changed || changed;
    const migContent = migrateEnvContent(u.database, migPassword);
    changed = (await writeFile(sys, sys.paths.envMigrateFile(id), migContent, { mode: 0o600, owner: APPS_USER, group: APPS_USER, secret: true })) || changed;
  }

  const next: EnvFile = {
    generated: generatedBlock(u, port, appPassword),
    userLines: current?.userLines ?? [],
  };
  const text = serializeEnvFile(next);
  if (current && serializeEnvFile(current) !== text) await backupEnvFile(sys, id, 'apply');
  changed = (await writeFile(sys, sys.paths.envFile(id), text, { mode: 0o600, owner: APPS_USER, group: APPS_USER, secret: true })) || changed;
  return { ...(db ? { db } : {}), changed };
}

/**
 * Una base (o sus usuarios) que ya existe y no es de hangar no se usa sin `--takeover`. Los
 * usuarios ajenos nunca se tocan: hangar les cambiaría la contraseña y cortaría a quien los usa.
 */
async function checkForeignDatabase(sys: Sys, u: ResolvedEnv, state: State, takeover: boolean): Promise<void> {
  const foreign = await foreignDatabase(sys, state, u.database!);
  if (!foreign) return;
  if (foreign.users.length > 0) {
    throw new HangarError(
      `${u.ref}: en MySQL ya existen los usuarios ${foreign.users.join(', ')} y no son de hangar. ` +
        `Para no cambiarles la contraseña, usa otra base en el registro (hangar edit ${u.app}).`,
    );
  }
  if (!takeover) {
    throw new HangarError(
      `${u.ref}: la base ${u.database} ya existe en MySQL y no la creó hangar. ` +
        `Si es de otra app, usa otro nombre en el registro (hangar edit ${u.app}). ` +
        `Si es la base de esta misma app y quieres que hangar la use (sin borrarla nunca): hangar apply ${u.ref} --takeover`,
    );
  }
  sys.log.info(`${u.ref}: la base ${u.database} ya existía; hangar la usa y nunca la borrará.`);
}

// ---------------------------------------------------------------------------
// Nginx
// ---------------------------------------------------------------------------

/** Nombres de `server_name` de un archivo de configuración de Nginx. */
export function serverNames(conf: string): string[] {
  const names = new Set<string>();
  const noComments = conf.replace(/#[^\n]*/g, '');
  for (const m of noComments.matchAll(/\bserver_name\s+([^;]+);/g)) {
    for (const n of m[1]!.trim().split(/\s+/)) if (n && n !== '_') names.add(n.toLowerCase());
  }
  return [...names];
}

export interface LegacySite {
  /** Entrada en sites-enabled. */
  entry: string;
  content: string;
  names: string[];
}

/** Vhosts que no son de hangar y sirven alguno de los dominios (apps que se pasan a hangar con --takeover). */
export async function findLegacySites(sys: Sys, domains: string[]): Promise<LegacySite[]> {
  const out: LegacySite[] = [];
  const want = new Set(domains.map((d) => d.toLowerCase()));
  for (const name of await listDir(sys.paths.nginxSitesEnabled)) {
    if (name.startsWith('hangar-')) continue;
    const entry = path.join(sys.paths.nginxSitesEnabled, name);
    const content = await readText(entry).catch(() => undefined);
    if (content === undefined) continue;
    const names = serverNames(content);
    if (names.some((n) => want.has(n))) out.push({ entry, content, names });
  }
  return out;
}

/** Cambios para retirar vhosts antiguos: se guardan en /var/lib/hangar/legacy y se quita la entrada de sites-enabled. */
async function legacyTakeover(sys: Sys, u: ResolvedEnv, sites: LegacySite[]): Promise<NginxChange[]> {
  const mine = new Set([u.domain!, ...u.aliases].map((d) => d.toLowerCase()));
  const changes: NginxChange[] = [];
  for (const s of sites) {
    const foreign = s.names.filter((n) => !mine.has(n));
    if (foreign.length > 0) {
      throw new HangarError(
        `${s.entry} sirve ${u.ref} junto con otros dominios (${foreign.join(', ')}). ` +
          'Sepáralo en un archivo por app, o agrega esos dominios como aliases, y vuelve a correr apply.',
      );
    }
    await ensureDir(sys, sys.paths.legacyDir, { mode: 0o750, owner: 'root', group: 'hangar' });
    await writeFile(sys, path.join(sys.paths.legacyDir, path.basename(s.entry)), s.content, { mode: 0o640, owner: 'root', group: 'hangar' });
    if ((await readLink(s.entry)) !== undefined) changes.push({ kind: 'link', link: s.entry, target: null });
    else changes.push({ kind: 'file', file: s.entry, content: null });
  }
  return changes;
}

/**
 * Zonas limit_req: las del registro más las que aún usan vhosts existentes (para que
 * aplicar una app no rompa el vhost de otra cuyo rate_limit se quitó pero no se reaplicó).
 */
export async function globalZones(sys: Sys, model: ConfigModel): Promise<LimitZone[]> {
  const zones = new Map(limitZones(model.apps.values()).map((z) => [z.name, z]));
  const old = (await readText(sys.paths.nginxGlobalConf)) ?? '';
  const oldZones = new Map([...old.matchAll(/zone=(\w+):\S+\s+rate=([^;\s]+);/g)].map((m) => [m[1]!, m[2]!]));
  const used = new Set<string>();
  for (const name of await listDir(sys.paths.nginxSitesAvailable)) {
    if (!name.startsWith('hangar-')) continue;
    const text = (await readText(path.join(sys.paths.nginxSitesAvailable, name))) ?? '';
    for (const m of text.matchAll(/limit_req zone=(\w+)/g)) used.add(m[1]!);
  }
  for (const z of used) if (!zones.has(z) && oldZones.has(z)) zones.set(z, { name: z, rate: oldZones.get(z)! });
  return [...zones.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Archivo htpasswd vacío para entornos con basic_auth (así `nginx -t` pasa hasta que se agreguen usuarios). */
async function ensureHtpasswd(sys: Sys, u: ResolvedEnv): Promise<boolean> {
  const needs = u.nginx.basic_auth || Object.values(u.nginx.locations).some((l) => l.basic_auth === true);
  if (!needs) return false;
  const file = sys.paths.htpasswdFile(u.vhost);
  if (await exists(file)) return false;
  await ensureDir(sys, path.dirname(file), { mode: 0o750, owner: 'root', group: 'www-data' });
  const changed = await writeFile(sys, file, '', { mode: 0o640, owner: 'root', group: 'www-data' });
  sys.log.warn(`${u.ref} tiene basic_auth y aún no tiene usuarios: agrégalos con hangar basic-auth set ${u.ref} <usuario>`);
  return changed;
}

/**
 * Snippet propio (`nginx.extra`): se copia a /etc/hangar/snippets/extra/<vhost>.conf dentro de la
 * misma transacción que el vhost. Si tiene un error, `nginx -t` falla y se restaura la copia anterior,
 * así un snippet roto nunca queda activo.
 */
export async function extraChanges(sys: Sys, u: ResolvedEnv): Promise<NginxChange[]> {
  const active = extraSnippetFile(sys, u.vhost);
  if (!u.nginx.extra) return (await exists(active)) ? [{ kind: 'file', file: active, content: null }] : [];
  const src = sys.paths.userNginxFile(u.nginx.extra);
  const content = await readText(src);
  if (content === undefined) throw new HangarError(`${u.ref}: no existe el snippet ${src} (nginx.extra)`);
  return [{ kind: 'file', file: active, content }];
}

function vhostChanges(sys: Sys, vhost: string, content: string): NginxChange[] {
  return [
    { kind: 'file', file: sys.paths.vhostFile(vhost), content },
    { kind: 'link', link: sys.paths.vhostLink(vhost), target: sys.paths.vhostFile(vhost) },
  ];
}

interface NginxResult {
  cert: { name: string; action: string };
  legacy: string[];
  changed: boolean;
}

/** Vhost y certificado de una unidad con dominio propio (plan 1.4, «Certificados»). */
async function applyNginx(
  sys: Sys,
  model: ConfigModel,
  u: ResolvedEnv,
  ctx: { ports: Map<string, number>; paused: boolean; reuseCert?: string; globalConf: string; state: State; replaces?: string; takeover: boolean },
): Promise<NginxResult> {
  const mode = certMode(model.server);
  const domains = [u.domain!, ...u.aliases];
  const req: CertRequest = { certName: unitCertName(u.vhost), domains, email: model.server.server.email, mode };
  const mounts: MountTarget[] = u.apiMounts.map((m) => {
    const api = getApp(model, u.app).units.find((x) => x.env === u.env && x.component === m.component)!;
    const port = ctx.ports.get(api.vhost);
    if (port === undefined) throw new HangarError(`falta el puerto de ${api.ref}`);
    const apiPaused = Boolean(ctx.state.units[api.vhost]?.paused) || !api.enabled;
    return { unit: api, port, ...(apiPaused ? { paused: true } : {}) };
  });
  const port = u.type === 'api' ? ctx.ports.get(u.vhost) : undefined;
  const base = { unit: u, paused: ctx.paused, mounts, ...(port !== undefined ? { port } : {}) };
  const global: NginxChange = { kind: 'file', file: sys.paths.nginxGlobalConf, content: ctx.globalConf };
  let changed = await ensureHtpasswd(sys, u);
  const extra = await extraChanges(sys, u);

  const legacySites = await findLegacySites(sys, domains);
  if (legacySites.length > 0 && !ctx.takeover) {
    throw new HangarError(
      `${u.ref}: ${legacySites.map((s) => s.entry).join(', ')} (fuera de hangar) ya sirve ${domains.filter((d) => legacySites.some((s) => s.names.includes(d.toLowerCase()))).join(', ')}. ` +
        'Hangar no toca sitios que no creó. Si es otra app, usa otro dominio. ' +
        `Si es esta misma app y quieres que hangar la reemplace (guarda una copia en ${sys.paths.legacyDir}): hangar apply ${u.ref} --takeover`,
    );
  }
  let cert = await existingCertificate(sys, req, ctx.reuseCert);
  const legacy = legacySites.map((s) => s.entry);
  let takenOver = false;

  if (!cert && mode !== 'self-signed') {
    // Takeover sin un certificado que cubra todos los nombres (D-121): hangar toma el sitio con el
    // certificado que ya tiene el dominio principal, que sigue funcionando, y con su vhost (que
    // incluye acme.conf) pide el certificado completo. Solo los alias pueden ver unos segundos el
    // certificado anterior.
    const partial = legacySites.length > 0 ? await findExistingCert(sys, [u.domain!]) : undefined;
    if (legacySites.length > 0 && !partial) {
      throw new HangarError(
        `${u.ref}: ${legacy.join(', ')} sirve hoy ${u.domain} y no hay ningún certificado de ${u.domain} en ${path.join(sys.paths.letsencryptDir, 'live')}. ` +
          'Para no cortar el sitio, emite el certificado con el vhost actual (certbot) o quita los alias nuevos, y vuelve a correr apply.',
      );
    }
    if (dnsCheckEnabled(model.server)) {
      const checks = await checkDomains(sys, model.server, domains);
      const failed = checks.filter((c) => !c.ok);
      if (failed.length > 0) {
        throw new HangarError(`${u.ref}: estos dominios no apuntan a este servidor; no se pide el certificado:\n${dnsAdvice(model.server, sys, failed)}`);
      }
    }
    if (partial) {
      sys.log.step(`${u.ref}: hangar toma ${legacy.join(', ')} con el certificado ${partial} (cubre ${u.domain}) y pide uno para ${domains.join(', ')}…`);
      const step1 = await renderVhost(sys, { ...base, httpOnly: false, cert: certPaths(sys, mode, partial) });
      const cut = await legacyTakeover(sys, u, legacySites);
      if (!sys.dryRun) changed = (await applyNginxChanges(sys, [global, ...extra, ...cut, ...vhostChanges(sys, u.vhost, step1)])) || changed;
      takenOver = true;
    } else if (!sys.dryRun) {
      // Paso 1: vhost solo HTTP con acme.conf. Si ya hay un certificado anterior (por ejemplo
      // al agregar un alias), se mantiene el HTTPS con ese certificado para no cortar el sitio.
      const previous = (await exists(certPaths(sys, mode, req.certName).fullchain)) ? certPaths(sys, mode, req.certName) : undefined;
      const step1 = await renderVhost(sys, { ...base, httpOnly: previous === undefined, ...(previous ? { cert: previous } : {}) });
      changed = (await applyNginxChanges(sys, [global, ...extra, ...vhostChanges(sys, u.vhost, step1)])) || changed;
    }
  }
  if (!cert) {
    sys.log.step(`Certificado para ${domains.join(', ')}…`);
    try {
      cert = await ensureCertificate(sys, req, ctx.reuseCert);
    } catch (err) {
      if (!takenOver) throw err;
      throw new HangarError(
        `${(err as Error).message}\n${u.ref} ya lo sirve hangar con el certificado anterior: ${u.domain} funciona, los alias pueden mostrar un aviso de certificado. ` +
          `Revisa que los alias apunten a este servidor y vuelve a correr hangar apply ${u.ref}. La configuración anterior quedó en ${sys.paths.legacyDir}.`,
      );
    }
    changed = true;
  }
  const takeover = takenOver ? [] : await legacyTakeover(sys, u, legacySites);
  const full = await renderVhost(sys, { ...base, httpOnly: false, cert: cert.paths as CertPaths });
  const replaced: NginxChange[] = ctx.replaces
    ? [
        { kind: 'link', link: sys.paths.vhostLink(ctx.replaces), target: null },
        { kind: 'file', file: sys.paths.vhostFile(ctx.replaces), content: null },
      ]
    : [];
  changed = (await applyNginxChanges(sys, [global, ...extra, ...takeover, ...replaced, ...vhostChanges(sys, u.vhost, full)])) || changed;
  return { cert: { name: cert.certName, action: cert.action }, legacy, changed };
}

// ---------------------------------------------------------------------------
// PM2
// ---------------------------------------------------------------------------

async function applyPm2(sys: Sys, u: ResolvedEnv, paused: boolean): Promise<{ pm2: UnitReport['pm2']; changed: boolean }> {
  const id = idOf(u);
  const current = (await isDir(sys.paths.currentLink(id))) ? sys.paths.currentLink(id) : undefined;
  const changed = await writeEcosystem(sys, u, current);
  if (paused || !current) return { pm2: 'registered', changed };
  const running = (await pm2List(sys)).some((p) => p.name === u.vhost && p.status !== 'stopped');
  // Cambió el .env o las vars: se recarga sin redesplegar (plan 1.5).
  if (changed || !running) {
    await startOrReload(sys, u);
    return { pm2: 'reloaded', changed: true };
  }
  return { pm2: 'none', changed };
}

// ---------------------------------------------------------------------------
// Orquestación
// ---------------------------------------------------------------------------

async function applyUnit(sys: Sys, model: ConfigModel, u: ResolvedEnv, state: State, ports: Map<string, number>, globalConf: string, opts: ApplyOptions): Promise<UnitReport> {
  sys.log.step(`Aplicando ${u.ref}…`);
  const prev = state.units[u.vhost] ?? {};
  const paused = Boolean(prev.paused) || !u.enabled;
  const report: UnitReport = { ref: u.ref, vhost: u.vhost, type: u.type, legacy: [], pm2: 'none', paused, changed: false };
  if (u.domain) report.domain = u.domain;
  const port = ports.get(u.vhost);
  if (port !== undefined) report.port = port;

  if (!sys.dryRun && !state.units[u.vhost]?.ref) {
    // Se anota antes de crear carpetas: si apply se corta, la próxima vez la carpeta consta como de hangar.
    await updateState(sys, (s) => {
      unitState(s, u.vhost).ref = u.ref;
    });
  }

  report.changed = (await ensureUnitDirs(sys, u)) || report.changed;

  if (u.type === 'api') {
    const env = await ensureEnvFiles(sys, u, port!, { state, takeover: Boolean(opts.takeover) });
    report.changed = env.changed || report.changed;
    if (env.db && u.database) report.database = { name: u.database, created: env.db.created, adopted: env.db.adopted };
  }

  if (u.domain && !opts.noNginx) {
    const n = await applyNginx(sys, model, u, { ports, paused, globalConf, state, takeover: Boolean(opts.takeover), ...(prev.cert_name ? { reuseCert: prev.cert_name } : {}), ...(opts.replaceVhosts?.get(u.vhost) ? { replaces: opts.replaceVhosts.get(u.vhost)! } : {}) });
    report.cert = n.cert;
    report.legacy = n.legacy;
    report.changed = n.changed || report.changed;
  }

  if (u.type === 'api') {
    const p = await applyPm2(sys, u, paused);
    report.pm2 = p.pm2;
    report.changed = p.changed || report.changed;
  }

  const now = sys.now().toISOString();
  await updateState(sys, (s) => {
    const us = unitState(s, u.vhost);
    us.ref = u.ref;
    us.created_at ??= now;
    if (report.changed || !us.applied_at) us.applied_at = now;
    if (report.database && us.database !== report.database.name) {
      // Primera vez que hangar ve esta base: si ya existía, es adoptada y nunca se borra.
      us.database = report.database.name;
      us.db_adopted = report.database.adopted;
    }
    if (report.cert) {
      if (report.cert.name !== unitCertName(u.vhost)) us.cert_name = report.cert.name;
      else delete us.cert_name;
    }
  });
  return report;
}

/** Aplica unidades ya resueltas. Toma el candado de cada entorno. */
export async function applyUnits(sys: Sys, model: ConfigModel, units: ResolvedEnv[], opts: ApplyOptions = {}): Promise<ApplyReport> {
  // Antes de anotar nada en state.json (los puertos lo hacen): una carpeta de otra app no se toca.
  const before = await readState(sys);
  for (const app of new Set(units.map((u) => u.app))) {
    const foreignDir = await foreignAppDir(sys, before, app);
    if (foreignDir) {
      throw new HangarError(
        `${app}: ${foreignDir} ya existe y no es de hangar. Para no tocar esa app, elige otro nombre ` +
          `(por ejemplo ${await suggestAppName(sys, model, before, app)}) y crea el registro con ese nombre.`,
      );
    }
  }
  const ports = await assignPorts(sys, model, units);
  const globalConf = await renderGlobalConf(sys, await globalZones(sys, model));
  const reports: UnitReport[] = [];
  for (const u of units) {
    const state = await readState(sys);
    reports.push(await withEnvLock(sys, u.vhost, () => applyUnit(sys, model, u, state, ports, globalConf, opts)));
  }
  const changed = reports.some((r) => r.changed);
  return { units: reports, changed };
}

/** `hangar apply <ref> [--no-nginx]`. */
export async function apply(sys: Sys, model: ConfigModel, ref: Ref, opts: ApplyOptions = {}): Promise<ApplyReport> {
  const units = selectUnits(model, ref);
  return audited(sys, 'apply', { ref: formatRef(ref), no_nginx: opts.noNginx, ...(opts.takeover ? { takeover: true } : {}) }, async () => {
    const report = await applyUnits(sys, model, units, opts);
    if (report.changed) await commitEtc(sys, `apply ${formatRef(ref)}`);
    return report;
  });
}


/** `hangar apply --all`: todas las apps del registro, en orden alfabético (al recuperar un servidor). */
export async function applyAll(sys: Sys, model: ConfigModel, opts: ApplyOptions = {}): Promise<ApplyReport> {
  const out: ApplyReport = { units: [], changed: false };
  for (const name of [...model.apps.keys()].sort()) {
    const r = await apply(sys, model, { app: name }, opts);
    out.units.push(...r.units);
    out.changed ||= r.changed;
  }
  return out;
}
