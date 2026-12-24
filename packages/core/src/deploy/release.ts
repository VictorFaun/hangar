/**
 * Releases y deploy (plan 1.3 y 1.6): activar una release ya extraída, comprobar que
 * responde y volver sola a la anterior si no. También rollback, promote y limpieza.
 * Todo corre como `apps` (ci-gate) o como root que se re-ejecuta como `apps`.
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { audited } from '../audit';
import { findUnit, findUnits, getApp, type ConfigModel } from '../config/load';
import type { ResolvedEnv } from '../config/types';
import { ForbiddenError, HangarError, NotFoundError, RevertedError } from '../errors';
import { ensureDir, exists, isDir, listDir, readLink, readText, remove, symlinkAtomic, writeFile } from '../fsx';
import { withEnvLock } from '../lock';
import { assertRelease, RE, type Ref } from '../naming';
import { APPS_USER, deleteProcess, ensureNodeVersion, startOrReload, writeEcosystem } from '../pm2';
import { pushDeploy, readState, unitState, updateState, type DeployRecord, type ReleaseMeta } from '../state';
import { mutate, query, record, type Sys } from '../sys';
import { deployWarnings, diagnosePort, hintFor, readTail } from '../hints';
import { allEntries, idOf, readEnvFile } from '../vars';

const NODE_MARKER = '.hangar-node';

export interface DeployOptions {
  meta: ReleaseMeta;
  kind?: DeployRecord['kind'];
  /** Se llama antes de activar (M5: migraciones). Si lanza, la versión activa sigue. */
  beforeActivate?: (u: ResolvedEnv, releaseDir: string) => Promise<void>;
}

export interface DeployResult {
  ref: string;
  release: string;
  result: DeployRecord['result'];
  message?: string;
  health?: { ok: boolean; status?: number };
  duration_ms: number;
}

/** Release activa (nombre) según el enlace `current`. */
export async function currentRelease(sys: Sys, u: ResolvedEnv): Promise<string | undefined> {
  const link = await readLink(sys.paths.currentLink(idOf(u)));
  if (!link) return undefined;
  const name = path.basename(link);
  return RE.release.test(name) ? name : undefined;
}

function runAs(sys: Sys): { user?: string } {
  return sys.isRoot ? { user: APPS_USER } : {};
}

// ---------------------------------------------------------------------------
// Preparación de la release
// ---------------------------------------------------------------------------

/** Enlaces relativos a shared/ (sobreviven a promote y a mover la carpeta del entorno). */
async function linkShared(sys: Sys, u: ResolvedEnv, dir: string): Promise<void> {
  if (u.type !== 'api') return;
  for (const [name, target] of [
    ['.env', '../../shared/.env'],
    ['logs', '../../shared/logs'],
  ] as const) {
    const p = path.join(dir, name);
    if ((await readLink(p)) === target) continue;
    await remove(sys, p, { recursive: true });
    await symlinkAtomic(sys, target, p);
  }
  // .env.migrate nunca se enlaza en la release.
  await remove(sys, path.join(dir, '.env.migrate'));
  // Carpetas compartidas (D-117): antes de instalar y migrar, para que las migraciones vean los archivos reales.
  for (const rel of u.shared_dirs) {
    const parts = rel.split('/');
    const p = path.join(dir, ...parts);
    const target = `${'../'.repeat(parts.length + 1)}shared/${rel}`;
    if ((await readLink(p)) === target) continue;
    if (await isDir(p)) {
      const inside = (await listDir(p)).filter((f) => f !== '.gitkeep' && f !== '.keep');
      if (inside.length > 0) sys.log.warn(`${u.ref}: el paquete trae archivos en ${rel}/ (${inside.length}); se ignoran y se usa la carpeta compartida`);
    }
    await remove(sys, p, { recursive: true });
    if (parts.length > 1) await ensureDir(sys, path.dirname(p), { mode: 0o750, owner: APPS_USER, group: APPS_USER });
    await symlinkAtomic(sys, target, p);
  }
}

/**
 * Dependencias de una API: si package-lock.json y la versión de Node son iguales a los de la
 * release activa, se reutilizan sus node_modules con enlaces duros; si no, `npm ci --omit=dev`.
 */
async function installDependencies(sys: Sys, u: ResolvedEnv, dir: string, current: string | undefined): Promise<string> {
  if (u.type !== 'api' || !(await exists(path.join(dir, 'package.json')))) return 'sin dependencias';
  const bin = await ensureNodeVersion(sys, u.node);
  const nodeVersion = path.basename(path.dirname(bin));
  const marker = path.join(dir, NODE_MARKER);
  if ((await isDir(path.join(dir, 'node_modules'))) && (await readText(marker))?.trim() === nodeVersion) return 'node_modules ya instalados';
  await remove(sys, path.join(dir, 'node_modules'), { recursive: true });
  const lock = await readText(path.join(dir, 'package-lock.json'));
  if (current && lock !== undefined) {
    const curDir = sys.paths.releaseDir(idOf(u), current);
    const sameLock = (await readText(path.join(curDir, 'package-lock.json'))) === lock;
    const sameNode = (await readText(path.join(curDir, NODE_MARKER)))?.trim() === nodeVersion;
    if (sameLock && sameNode && (await isDir(path.join(curDir, 'node_modules')))) {
      const r = await mutate(sys, 'cp', ['-al', path.join(curDir, 'node_modules'), path.join(dir, 'node_modules')], runAs(sys));
      if (r.exitCode === 0) {
        await writeFile(sys, marker, `${nodeVersion}\n`);
        return 'node_modules reutilizados';
      }
      await remove(sys, path.join(dir, 'node_modules'), { recursive: true });
    }
  }
  const args = lock !== undefined ? ['ci', '--omit=dev', '--no-audit', '--no-fund'] : ['install', '--omit=dev', '--no-audit', '--no-fund'];
  if (lock === undefined) sys.log.warn(`${u.ref}: el paquete no trae package-lock.json; se usa npm install`);
  sys.log.step(`npm ${args[0]} en ${u.ref}…`);
  const r = await mutate(sys, path.join(bin, 'npm'), args, {
    ...runAs(sys),
    cwd: dir,
    env: { PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, HOME: sys.paths.appsHome, NODE_ENV: 'production' },
    timeoutMs: 15 * 60_000,
  });
  if (r.exitCode !== 0) throw new HangarError(`npm ${args[0]} falló en ${u.ref}:\n${(r.stderr || r.stdout).trim().split('\n').slice(-15).join('\n')}`);
  await writeFile(sys, marker, `${nodeVersion}\n`);
  return `npm ${args[0]}`;
}

/** Web: exige index.html y escribe la configuración pública del entorno. */
async function prepareStatic(sys: Sys, u: ResolvedEnv, dir: string): Promise<void> {
  if (!(await exists(path.join(dir, 'index.html')))) throw new HangarError(`${u.ref}: la release no tiene index.html (¿la carpeta "output" es la correcta?)`);
  if (u.public_config) {
    const rel = u.public_config_path.replace(/^\/+/, '');
    if (rel.split('/').includes('..')) throw new HangarError(`public_config_path inválido: ${u.public_config_path}`);
    await writeFile(sys, path.join(dir, ...rel.split('/')), `${JSON.stringify(u.public_config, null, 2)}\n`, { mode: 0o644 });
  }
}

// ---------------------------------------------------------------------------
// Healthcheck
// ---------------------------------------------------------------------------

export interface HealthResult {
  ok: boolean;
  status?: number;
  message?: string;
  /** Inicio del cuerpo de una respuesta que no fue 200 (para reconocer problemas conocidos). */
  body?: string;
}

export async function apiHealth(sys: Sys, u: ResolvedEnv, port: number, attempts = 30): Promise<HealthResult> {
  const url = `http://127.0.0.1:${port}${u.healthcheck}`;
  let last: HealthResult = { ok: false, message: 'sin respuesta' };
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await sys.net.fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      last = { ok: res.status === 200, status: res.status };
      if (last.ok) return last;
      last.body = (await res.text().catch(() => '')).slice(0, 2000);
    } catch (err) {
      last = { ok: false, message: (err as Error).message };
    }
    await sys.sleep(1000);
  }
  return last;
}

/** Pide la página al Nginx local con el dominio del entorno. */
export async function staticHealth(sys: Sys, u: ResolvedEnv, attempts = 5): Promise<{ ok: boolean; status?: number; message?: string }> {
  if (!u.domain) return { ok: true, message: 'sin dominio propio' };
  if (!(await exists(sys.paths.vhostFile(u.vhost)))) return { ok: true, message: 'sin vhost (apply --no-nginx): no se comprueba' };
  const accepted = new Set([200]);
  if (u.nginx.basic_auth) accepted.add(401);
  if (u.nginx.allow_ips.length > 0) accepted.add(403);
  let last: { ok: boolean; status?: number; message?: string } = { ok: false };
  for (let i = 0; i < attempts; i++) {
    const r = await query(sys, 'curl', ['-sk', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', '--resolve', `${u.domain}:443:127.0.0.1`, `https://${u.domain}/`]);
    const status = Number(r.stdout.trim());
    last = { ok: accepted.has(status), status, ...(r.exitCode !== 0 ? { message: r.stderr.trim() } : {}) };
    if (last.ok) return last;
    await sys.sleep(1000);
  }
  return last;
}

// ---------------------------------------------------------------------------
// Activación
// ---------------------------------------------------------------------------

async function switchTo(sys: Sys, u: ResolvedEnv, release: string): Promise<void> {
  await symlinkAtomic(sys, `releases/${release}`, sys.paths.currentLink(idOf(u)));
}

async function startApi(sys: Sys, u: ResolvedEnv, release: string, paused: boolean): Promise<void> {
  await writeEcosystem(sys, u, sys.paths.releaseDir(idOf(u), release));
  if (!paused) await startOrReload(sys, u);
}

async function health(sys: Sys, u: ResolvedEnv, port: number | undefined, paused: boolean): Promise<HealthResult> {
  if (paused) return { ok: true, message: 'entorno pausado: no se comprueba' };
  return u.type === 'api' ? apiHealth(sys, u, port!) : staticHealth(sys, u);
}

/**
 * Activa una release ya extraída (o copiada) en el entorno. Si no responde, vuelve a la
 * anterior y lanza RevertedError (código 5).
 */
export async function activateRelease(sys: Sys, u: ResolvedEnv, release: string, opts: DeployOptions): Promise<DeployResult> {
  assertRelease(release);
  const id = idOf(u);
  const dir = sys.paths.releaseDir(id, release);
  const started = Date.now();
  if (!(await isDir(dir))) throw new NotFoundError(`no existe la release ${release} en ${u.ref}`);
  if (!(await isDir(sys.paths.sharedDir(id)))) throw new HangarError(`${u.ref} no está preparado: corre hangar apply ${u.ref}`);

  return withEnvLock(sys, u.vhost, async () => {
    const state = await readState(sys);
    const us = state.units[u.vhost] ?? {};
    const port = us.port;
    if (u.type === 'api' && !port) throw new HangarError(`${u.ref} no tiene puerto: corre hangar apply ${u.ref}`);
    const paused = Boolean(us.paused) || !u.enabled;
    const previous = await currentRelease(sys, u);
    const record = (result: DeployRecord['result'], message?: string): DeployRecord => ({
      release,
      ...(opts.meta.commit ? { commit: opts.meta.commit } : {}),
      ...(opts.meta.branch ? { branch: opts.meta.branch } : {}),
      at: sys.now().toISOString(),
      result,
      origin: sys.origin,
      actor: sys.actor,
      duration_ms: Date.now() - started,
      kind: opts.kind ?? 'deploy',
      ...(message ? { message } : {}),
    });

    sys.log.step(`Preparando ${release} en ${u.ref}…`);
    await linkShared(sys, u, dir);
    if (u.type === 'api') {
      sys.log.info(`  ${await installDependencies(sys, u, dir, previous)}`);
      // Avisos preventivos (D-095, D-096): no bloquean el deploy.
      const env = await readEnvFile(sys, id);
      const warnings = await deployWarnings(dir, {
        database: Boolean(u.database),
        envKeys: new Set(Object.keys(env ? allEntries(env) : {})),
        ...(await readText(path.join(dir, NODE_MARKER)).then((v) => (v?.trim() ? { nodeVersion: v.trim() } : {}))),
      });
      for (const w of warnings) sys.log.warn(`${u.ref}: ${w}`);
    }
    else await prepareStatic(sys, u, dir);

    if (opts.beforeActivate) {
      try {
        await opts.beforeActivate(u, dir);
      } catch (err) {
        await updateState(sys, (s) => pushDeploy(unitState(s, u.vhost), record('migration_failed', (err as Error).message)));
        throw err;
      }
    }

    sys.log.step(`Activando ${release}…`);
    await switchTo(sys, u, release);
    if (u.type === 'api') await startApi(sys, u, release, paused);
    const h = sys.dryRun ? { ok: true } : await health(sys, u, port, paused);

    if (!h.ok) {
      const base = h.status ? `respondió ${h.status}` : (h.message ?? 'no respondió');
      // Si el error es un problema conocido, se explica (D-095).
      let hint: string | undefined;
      if (u.type === 'api') {
        hint = hintFor(h.body) ?? hintFor(await readTail(path.join(sys.paths.logsDir(id), 'error.log'), 16 * 1024));
        // Sin respuesta: ¿se cayó, o escucha en otro puerto?
        if (!hint && !h.status && port) hint = await diagnosePort(sys, u.vhost, port);
      }
      const why = hint ? `${base}: ${hint}` : base;
      sys.log.warn(`${u.ref}: el healthcheck falló (${why}); se vuelve a ${previous ?? 'nada'}`);
      if (previous && previous !== release) {
        await switchTo(sys, u, previous);
        if (u.type === 'api') await startApi(sys, u, previous, paused);
      } else {
        await remove(sys, sys.paths.currentLink(id));
        if (u.type === 'api') await deleteProcess(sys, u.vhost);
      }
      await updateState(sys, (s) => {
        const x = unitState(s, u.vhost);
        x.last_health = { at: sys.now().toISOString(), ok: false, ...(h.status ? { status: h.status } : {}), message: why };
        pushDeploy(x, record('reverted', why));
      });
      throw new RevertedError(`${u.ref}: ${release} no pasó el healthcheck (${why}); sigue activa ${previous ?? 'ninguna release'}`);
    }

    await updateState(sys, (s) => {
      const x = unitState(s, u.vhost);
      x.ref = u.ref;
      if (previous && previous !== release) x.previous = [previous, ...(x.previous ?? []).filter((r) => r !== previous && r !== release)].slice(0, 10);
      x.current = release;
      x.releases = { ...x.releases, [release]: x.releases?.[release] ?? opts.meta };
      x.last_health = { at: sys.now().toISOString(), ok: true, ...(h.status ? { status: h.status } : {}) };
      pushDeploy(x, record('ok'));
    });
    await cleanupReleases(sys, u);
    sys.log.info(`${u.ref}: activa ${release}${paused ? ' (pausado: se verá al reanudar)' : ''}`);
    return { ref: u.ref, release, result: 'ok', health: { ok: true, ...(h.status ? { status: h.status } : {}) }, duration_ms: Date.now() - started };
  });
}

/** Borra las releases que sobran según keep_releases. Nunca la activa ni la anterior. */
export async function cleanupReleases(sys: Sys, u: ResolvedEnv): Promise<string[]> {
  const id = idOf(u);
  const all = (await listDir(sys.paths.releasesDir(id))).filter((r) => RE.release.test(r)).sort().reverse();
  const state = await readState(sys);
  const us = state.units[u.vhost];
  const keep = new Set(all.slice(0, Math.max(1, u.keep_releases)));
  const current = await currentRelease(sys, u);
  if (current) keep.add(current);
  if (us?.previous?.[0]) keep.add(us.previous[0]);
  const removed: string[] = [];
  for (const r of all) {
    if (keep.has(r)) continue;
    await remove(sys, sys.paths.releaseDir(id, r), { recursive: true });
    removed.push(r);
  }
  if (removed.length > 0) await forgetReleases(sys, u, removed);
  return removed;
}

/** Quita de state.json las releases que ya no están en el disco. */
export async function forgetReleases(sys: Sys, u: ResolvedEnv, removed: string[]): Promise<void> {
  await updateState(sys, (s) => {
    const x = unitState(s, u.vhost);
    for (const r of removed) delete x.releases?.[r];
    x.previous = (x.previous ?? []).filter((r) => !removed.includes(r));
  });
}

// ---------------------------------------------------------------------------
// hangar deploy, rollback, releases, promote
// ---------------------------------------------------------------------------

/** `hangar deploy <ref>@<env> <release>`: activa una release ya subida. */
export async function deployCommand(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, release: string, opts: Partial<DeployOptions> = {}): Promise<DeployResult> {
  const u = findUnit(model, ref);
  assertRelease(release);
  const state = await readState(sys);
  const meta = state.units[u.vhost]?.releases?.[release] ?? { commit: release.slice(-7), created_at: sys.now().toISOString() };
  return audited(sys, 'deploy', { ref: u.ref, release }, () => activateRelease(sys, u, release, { meta, ...opts }));
}

export interface ReleaseRow {
  release: string;
  date: string;
  commit?: string;
  branch?: string;
  promoted_from?: string;
  current: boolean;
}

export async function listReleases(sys: Sys, model: ConfigModel, ref: Ref): Promise<ReleaseRow[]> {
  const u = findUnit(model, ref, 'prod');
  const state = await readState(sys);
  const metas = state.units[u.vhost]?.releases ?? {};
  const current = await currentRelease(sys, u);
  const names = (await listDir(sys.paths.releasesDir(idOf(u)))).filter((r) => RE.release.test(r)).sort().reverse();
  return names.map((r) => {
    const m = metas[r];
    const d = r.slice(0, 15);
    return {
      release: r,
      date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)} ${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)} UTC`,
      ...(m?.commit ? { commit: m.commit } : { commit: r.slice(-7) }),
      ...(m?.branch ? { branch: m.branch } : {}),
      ...(m?.promoted_from ? { promoted_from: m.promoted_from } : {}),
      current: r === current,
    };
  });
}

/** `hangar rollback <ref>@<env> [release]`: vuelve a la anterior o a la indicada. */
export async function rollback(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, release?: string): Promise<DeployResult> {
  const u = findUnit(model, ref);
  const state = await readState(sys);
  const current = await currentRelease(sys, u);
  let target = release;
  if (target) assertRelease(target);
  else {
    const candidates = [...(state.units[u.vhost]?.previous ?? [])];
    const older = (await listDir(sys.paths.releasesDir(idOf(u)))).filter((r) => RE.release.test(r) && (!current || r < current)).sort().reverse();
    for (const r of [...candidates, ...older]) {
      if (r !== current && (await isDir(sys.paths.releaseDir(idOf(u), r)))) {
        target = r;
        break;
      }
    }
  }
  if (!target) throw new NotFoundError(`${u.ref} no tiene una release anterior a la cual volver`);
  if (target === current) throw new HangarError(`${target} ya es la release activa de ${u.ref}`);
  const meta = state.units[u.vhost]?.releases?.[target] ?? { commit: target.slice(-7), created_at: sys.now().toISOString() };
  return audited(sys, 'rollback', { ref: u.ref, release: target }, () => activateRelease(sys, u, target, { meta, kind: 'rollback' }));
}

export interface PromoteOptions {
  /** Confirmación para destinos protegidos (interactiva o --yes). */
  yes?: boolean;
  beforeActivate?: DeployOptions['beforeActivate'];
}

/**
 * `hangar promote <app> --from <a> --to <b>`: activa en `b` exactamente la release que corre en `a`,
 * sin recompilar. En proyectos, primero las APIs; si una falla, las webs no se tocan.
 */
export async function promote(sys: Sys, model: ConfigModel, ref: Ref, from: string, to: string, opts: PromoteOptions = {}): Promise<DeployResult[]> {
  if (from === to) throw new HangarError('el origen y el destino son el mismo entorno');
  const targets = findUnits(model, { ...ref, env: to });
  const app = getApp(model, ref.app);
  if (targets.some((u) => u.protected) && !opts.yes) throw new ForbiddenError(`${ref.app}@${to} es protegido: confirma la promoción (o usa --yes)`);
  const pairs = targets.map((t) => {
    const s = app.units.find((x) => x.env === from && x.component === t.component);
    if (!s) throw new NotFoundError(`${ref.app} no tiene el entorno ${from}`);
    return { s, t };
  });
  return audited(sys, 'promote', { app: ref.app, component: ref.component, from, to }, async () => {
    const results: DeployResult[] = [];
    for (const { s, t } of pairs) {
      const release = await currentRelease(sys, s);
      if (!release) throw new NotFoundError(`${s.ref} no tiene una release activa para promover`);
      const src = sys.paths.releaseDir(idOf(s), release);
      const dst = sys.paths.releaseDir(idOf(t), release);
      if (!(await isDir(dst))) {
        sys.log.step(`Copiando ${release} de ${s.ref} a ${t.ref}…`);
        const tmp = `${dst}.partial`;
        await remove(sys, tmp, { recursive: true });
        record(sys, { action: 'other', target: dst, detail: `copia de ${src}` });
        if (!sys.dryRun) {
          // Copia completa (no enlaces duros): cada entorno escribe luego su propio config.json.
          await fs.cp(src, tmp, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true });
          await fs.rename(tmp, dst);
        }
      }
      const state = await readState(sys);
      const base = state.units[s.vhost]?.releases?.[release] ?? { commit: release.slice(-7), created_at: sys.now().toISOString() };
      results.push(await activateRelease(sys, t, release, { meta: { ...base, promoted_from: s.ref }, kind: 'promote', ...(opts.beforeActivate ? { beforeActivate: opts.beforeActivate } : {}) }));
    }
    return results;
  });
}
