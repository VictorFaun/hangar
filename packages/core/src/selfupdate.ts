/**
 * Actualización de la propia herramienta (especificación 13). Nunca toca las apps: no redespliega,
 * no reinicia procesos y no cambia bases ni `.env`. Solo cambian /opt/hangar, la configuración
 * (si hay migraciones), los archivos del sistema y los vhosts, y todo se revierte si algo falla.
 *
 * El trabajo que depende de la versión nueva (migrar la configuración, regenerar con sus
 * plantillas) lo hace el binario nuevo con `hangar internal upgrade-apply`. El binario viejo
 * orquesta, cambia `current` y revierte.
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { audited } from './audit';
import { loadConfig, type ConfigModel } from './config/load';
import type { ResolvedEnv } from './config/types';
import { migrateConfigFiles, pendingConfigMigrations, type FileMigration } from './confmigrate';
import { readDoctorMemory, refreshVersionCheck, runDoctor, writeDoctorMemory, type DoctorReport } from './doctor';
import { ForbiddenError, HangarError, NotFoundError, RevertedError } from './errors';
import { ensureDir, exists, listDir, readLink, readText, symlinkAtomic, unifiedDiff, writeFile } from './fsx';
import { commitEtc, etcCommitsSince, etcHead, restoreEtc } from './gitconfig';
import { applyNginxChanges, type NginxChange } from './nginx/apply';
import { vhostChanges } from './provision/lifecycle';
import { readState } from './state';
import { mutate, query, type Sys } from './sys';
import { writePanelSudoers, writeSystemFiles } from './system';
import {
  activeVersion,
  changelogBetween,
  fetchPackage,
  latestVersion,
  normalizeVersion,
  unpackPackage,
  updateSource,
  updateTmpDir,
} from './updates';
import { compareVersions, isValidVersion, parseVersion } from './version';

// ---------------------------------------------------------------------------
// Estado de la herramienta (/var/lib/hangar/tool.json)
// ---------------------------------------------------------------------------

export interface UpdateRecord {
  from: string;
  to: string;
  at: string;
  kind: 'update' | 'rollback';
  result: 'ok' | 'reverted';
  /** Commit de /etc/hangar antes de actualizar (para revertir migraciones). */
  pre_commit?: string;
  /** Migraciones de configuración aplicadas. */
  migrated?: string[];
  /** Copia de state.json antes de actualizar. */
  state_backup?: string;
  message?: string;
}

export interface ToolState {
  previous?: string;
  history: UpdateRecord[];
}

export async function readToolState(sys: Sys): Promise<ToolState> {
  const text = await readText(sys.paths.toolStateFile);
  if (!text?.trim()) return { history: [] };
  const data = JSON.parse(text) as Partial<ToolState>;
  return { ...(data.previous ? { previous: data.previous } : {}), history: data.history ?? [] };
}

async function writeToolState(sys: Sys, t: ToolState): Promise<void> {
  await writeFile(sys, sys.paths.toolStateFile, `${JSON.stringify({ ...t, history: t.history.slice(-50) }, null, 2)}\n`, { mode: 0o640 });
}

/** Cambia /opt/hangar/current de forma atómica y asegura /usr/local/bin/hangar. */
export async function switchCurrent(sys: Sys, version: string): Promise<boolean> {
  if (!isValidVersion(version)) throw new HangarError(`versión inválida: ${version}`);
  if (!(await exists(sys.paths.optVersion(version)))) throw new NotFoundError(`no existe ${sys.paths.optVersion(version)}`);
  const changed = await symlinkAtomic(sys, version, sys.paths.optCurrent);
  await symlinkAtomic(sys, path.posix.join('/opt/hangar/current/bin/hangar'), path.join(sys.paths.usrLocalBin, 'hangar'));
  return changed;
}

// ---------------------------------------------------------------------------
// Regeneración (vhosts y archivos del sistema con las plantillas de la versión que corre)
// ---------------------------------------------------------------------------

export interface RegenerateReport {
  system: boolean;
  vhosts: number;
  skipped: string[];
}

async function appliedUnits(sys: Sys, model: ConfigModel): Promise<ResolvedEnv[]> {
  const state = await readState(sys);
  return [...model.apps.values()].flatMap((a) => a.units).filter((u) => u.domain && state.units[u.vhost]);
}

/**
 * Vuelve a escribir los archivos del sistema y todos los vhosts, estos en una sola transacción
 * con `nginx -t`. No toca procesos ni datos. Una unidad que ya tenía un problema (por ejemplo
 * sin certificado) se salta con un aviso.
 */
export async function regenerateAll(sys: Sys, model: ConfigModel): Promise<RegenerateReport> {
  const files = await writeSystemFiles(sys, model.server, model.apps.values());
  const system = (await writePanelSudoers(sys)) || files;
  const state = await readState(sys);
  const changes: NginxChange[] = [];
  const skipped: string[] = [];
  for (const u of await appliedUnits(sys, model)) {
    try {
      const c = await vhostChanges(sys, model, u, state);
      if (c) changes.push(...c);
    } catch (e) {
      skipped.push(`${u.ref}: ${(e as Error).message}`);
      sys.log.warn(`${u.ref} no se regenera: ${(e as Error).message}`);
    }
  }
  const vhosts = changes.length > 0 && (await applyNginxChanges(sys, changes)) ? changes.length : 0;
  return { system, vhosts, skipped };
}

export interface UpgradePlan {
  version: string;
  migrations: FileMigration[];
  vhosts: { file: string; diff: string }[];
}

/** `hangar internal upgrade-plan`: lo que haría esta versión, sin cambiar nada. */
export async function upgradePlan(sys: Sys, version: string): Promise<UpgradePlan> {
  const migrations = await pendingConfigMigrations(sys);
  const model = await loadConfig(sys.paths);
  const state = await readState(sys);
  const vhosts: UpgradePlan['vhosts'] = [];
  for (const u of await appliedUnits(sys, model)) {
    const changes = await vhostChanges(sys, model, u, state).catch(() => undefined);
    for (const c of changes ?? []) {
      if (c.kind !== 'file' || c.content === null) continue;
      const before = await readText(c.file);
      if (before !== c.content) vhosts.push({ file: c.file, diff: unifiedDiff(c.file, before, c.content) });
    }
  }
  return { version, migrations, vhosts };
}

export interface UpgradeApplyReport {
  migrations: FileMigration[];
  regenerated: RegenerateReport;
}

/** `hangar internal upgrade-apply`: lo corre el binario nuevo durante self-update. */
export async function upgradeApply(sys: Sys): Promise<UpgradeApplyReport> {
  const migrated = await migrateConfigFiles(sys);
  const model = await loadConfig(sys.paths);
  const regenerated = await regenerateAll(sys, model);
  return { migrations: migrated.files, regenerated };
}

// ---------------------------------------------------------------------------
// self-update
// ---------------------------------------------------------------------------

export interface SelfUpdateResult {
  from: string;
  to: string;
  changed: boolean;
  /** Solo con --check. */
  check?: { changelog: string; migrations: FileMigration[]; vhosts: { file: string; diff: string }[] };
  migrations?: FileMigration[];
  regenerated?: RegenerateReport;
  doctor?: { new_errors: string[] };
}

function errorIds(report: Pick<DoctorReport, 'checks'>): Set<string> {
  return new Set(report.checks.filter((c) => c.level === 'error').map((c) => c.id));
}

function bin(sys: Sys, version: string): string {
  return path.join(sys.paths.optVersion(version), 'bin', 'hangar');
}

/** Versiones instaladas en /opt/hangar. */
export async function installedVersions(sys: Sys): Promise<string[]> {
  return (await listDir(sys.paths.opt)).filter((n) => isValidVersion(n)).sort(compareVersions);
}

/** Deja la activa, la anterior y la más nueva de las demás. */
async function pruneVersions(sys: Sys, keep: string[]): Promise<string[]> {
  const all = await installedVersions(sys);
  const others = all.filter((v) => !keep.includes(v));
  const extra = others.slice(-1);
  const removed: string[] = [];
  for (const v of others) {
    if (extra.includes(v)) continue;
    await fs.rm(sys.paths.optVersion(v), { recursive: true, force: true });
    removed.push(v);
  }
  return removed;
}

async function copyState(sys: Sys, label: string): Promise<string | undefined> {
  const text = await readText(sys.paths.stateFile);
  if (text === undefined) return undefined;
  await ensureDir(sys, sys.paths.systemBackupsDir, { mode: 0o700 });
  const file = path.join(sys.paths.systemBackupsDir, `state-${label}-${sys.now().toISOString().replace(/[-:.]/g, '')}.json`);
  await writeFile(sys, file, text, { mode: 0o600 });
  return file;
}

async function restoreStateCopy(sys: Sys, copy: string | undefined): Promise<void> {
  if (!copy) return;
  const text = await readText(copy);
  if (text !== undefined) await writeFile(sys, sys.paths.stateFile, text, { mode: 0o660, group: 'hangar' });
}

/** `hangar self-update <versión> [--check]`. */
export async function selfUpdate(sys: Sys, model: ConfigModel, versionArg: string, opts: { check?: boolean } = {}): Promise<SelfUpdateResult> {
  const to = normalizeVersion(versionArg);
  const from = await activeVersion(sys);
  if (!opts.check && from === to) {
    sys.log.info(`hangar ${to} ya es la versión activa.`);
    return { from, to, changed: false };
  }
  const checkOnly = Boolean(opts.check || sys.dryRun);
  const run = async (): Promise<SelfUpdateResult> => {
    const source = await updateSource(sys, model);
    if (!source) throw new HangarError('falta updates.source en server.yml (github:<owner>/<repo> o dir:/ruta), y el paquete instalado no trae su origen');
    const tmp = await updateTmpDir(sys, to);
    try {
      sys.log.step(`Descargando hangar ${to} y verificando el checksum`);
      const tarball = await fetchPackage(sys, source, to, tmp);
      const pkg = await unpackPackage(sys, tarball, to, tmp);
      if (checkOnly) {
        const changelog = changelogBetween((await readText(path.join(pkg, 'CHANGELOG.md'))) ?? '', from, to);
        const plan = await query(sys, path.join(pkg, 'bin', 'hangar'), ['internal', 'upgrade-plan', '--json'], { timeoutMs: 300_000 });
        if (plan.exitCode !== 0) throw new HangarError(`la versión ${to} no pudo calcular sus cambios: ${plan.stderr.trim()}`);
        const p = JSON.parse(plan.stdout) as UpgradePlan;
        return { from, to, changed: false, check: { changelog, migrations: p.migrations, vhosts: p.vhosts } };
      }
      return await applyUpdate(sys, from, to, pkg);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  };
  // Una descarga fallida también queda en audit.log: el panel la muestra si lanzó la actualización.
  return checkOnly ? run() : audited(sys, 'self-update', { from, to }, run);
}

/**
 * El panel (módulo panel) corre el código de /opt/hangar/current: tras cambiar de versión se
 * reinicia para que use la misma que hangar. No es una app: el servicio de las apps no se toca.
 * try-restart no hace nada si el panel no está corriendo.
 */
async function restartPanel(sys: Sys): Promise<void> {
  const r = await mutate(sys, 'systemctl', ['try-restart', 'hangar-panel.service'], { timeoutMs: 60_000 }, 'reiniciar el panel');
  if (r.exitCode !== 0) sys.log.warn(`no se pudo reiniciar el panel: ${r.stderr.trim()}`);
}

async function applyUpdate(sys: Sys, from: string, to: string, pkg: string): Promise<SelfUpdateResult> {
  const pre = await runDoctor(sys);
  await commitEtc(sys, `hangar: antes de self-update a ${to}`);
  const preCommit = await etcHead(sys);
  const stateBackup = await copyState(sys, `pre-${to}`);
  const tool = await readToolState(sys);
  let switched = false;
  try {
    sys.log.step(`Instalando ${to} junto a ${from} (install.sh --upgrade, sin activar)`);
    const install = await mutate(sys, 'bash', [path.join(pkg, 'installer', 'install.sh'), '--upgrade', '--no-activate'], {
      timeoutMs: 1_800_000,
      onOutput: (c) => sys.log.debug(c.trimEnd()),
    });
    if (install.exitCode !== 0) throw new HangarError(`install.sh --upgrade falló: ${(install.stderr || install.stdout).trim().split('\n').slice(-5).join('\n')}`);

    sys.log.step('Migrando la configuración y regenerando con las plantillas nuevas');
    const apply = await mutate(sys, bin(sys, to), ['internal', 'upgrade-apply', '--json'], { timeoutMs: 600_000 });
    if (apply.exitCode !== 0) throw new HangarError(`la versión ${to} no pudo aplicar sus cambios: ${(apply.stderr || apply.stdout).trim().split('\n').slice(-5).join('\n')}`);
    const report = JSON.parse(apply.stdout) as UpgradeApplyReport;

    sys.log.step(`Activando ${to}`);
    switched = await switchCurrent(sys, to);
    const doctor = await mutate(sys, bin(sys, to), ['doctor', '--json'], { timeoutMs: 300_000 });
    let post: DoctorReport;
    try {
      post = JSON.parse(doctor.stdout) as DoctorReport;
    } catch {
      throw new HangarError(`hangar doctor de la versión ${to} no respondió: ${doctor.stderr.trim()}`);
    }
    const before = errorIds(pre);
    // El healthcheck de las APIs va directo a su puerto: la actualización no lo cambia, y una app
    // que empieza a fallar sola no es motivo para volver atrás (D-095).
    const newErrors = [...errorIds(post)].filter((id) => !before.has(id) && !id.startsWith('health-'));
    if (newErrors.length > 0) {
      const detail = post.checks.filter((c) => c.level === 'error' && newErrors.includes(c.id)).map((c) => c.message);
      throw new HangarError(`hangar doctor encontró problemas nuevos con ${to}: ${detail.join('; ')}`);
    }

    const migrated = report.migrations.flatMap((m) => m.applied);
    tool.previous = from;
    tool.history.push({
      from,
      to,
      at: sys.now().toISOString(),
      kind: 'update',
      result: 'ok',
      ...(preCommit ? { pre_commit: preCommit } : {}),
      ...(migrated.length > 0 ? { migrated: [...new Set(migrated)] } : {}),
      ...(stateBackup ? { state_backup: stateBackup } : {}),
    });
    await writeToolState(sys, tool);
    await restartPanel(sys);
    const removed = await pruneVersions(sys, [to, from]);
    if (removed.length > 0) sys.log.info(`Versiones viejas borradas: ${removed.join(', ')}`);
    return { from, to, changed: true, migrations: report.migrations, regenerated: report.regenerated, doctor: { new_errors: [] } };
  } catch (e) {
    const message = (e as Error).message;
    sys.log.warn(`self-update falló: ${message}. Volviendo a ${from}.`);
    if (switched || (await readLink(sys.paths.optCurrent)) !== from) await switchCurrent(sys, from).catch(() => undefined);
    if (preCommit && (await etcHead(sys)) !== preCommit) await restoreEtc(sys, preCommit, `hangar: self-update a ${to} revertido`);
    const stateNow = await readText(sys.paths.stateFile);
    if (stateBackup && stateNow !== undefined && (await readText(stateBackup)) !== stateNow) {
      // Solo si cambió el formato: un deploy concurrente con el mismo formato se conserva.
      const versionOf = (t: string | undefined) => (t ? (JSON.parse(t) as { schema_version?: number }).schema_version : undefined);
      if (versionOf(stateNow) !== versionOf(await readText(stateBackup))) await restoreStateCopy(sys, stateBackup);
    }
    await regenerateAll(sys, await loadConfig(sys.paths)).catch((err: Error) => sys.log.warn(`no se pudo regenerar con ${from}: ${err.message}`));
    tool.history.push({ from, to, at: sys.now().toISOString(), kind: 'update', result: 'reverted', message });
    await writeToolState(sys, tool);
    if (switched) await restartPanel(sys).catch(() => undefined);
    throw new RevertedError(`self-update a ${to} falló y hangar volvió a ${from}: ${message}`);
  }
}

/** `hangar self-update --rollback`: vuelve a la versión anterior. */
export async function selfRollback(sys: Sys, opts: { yes?: boolean } = {}): Promise<SelfUpdateResult & { undone_commits?: string[] }> {
  const tool = await readToolState(sys);
  const active = await activeVersion(sys);
  const prev = tool.previous;
  if (!prev || prev === active) throw new NotFoundError('no hay una versión anterior registrada');
  if (!(await exists(sys.paths.optVersion(prev)))) throw new NotFoundError(`la versión ${prev} ya no está instalada en ${sys.paths.optVersion(prev)}`);
  const last = [...tool.history].reverse().find((h) => h.kind === 'update' && h.result === 'ok' && h.to === active);
  const migrated = Boolean(last?.migrated?.length && last.pre_commit);
  const undone = migrated ? await etcCommitsSince(sys, last!.pre_commit!) : [];
  if (migrated && !opts.yes && !sys.dryRun) {
    throw new ForbiddenError(
      `la actualización a ${active} migró la configuración: volver a ${prev} deja /etc/hangar como antes de actualizar y deshace ${undone.length} commit(s):\n${undone.join('\n')}\nConfirma con --yes`,
    );
  }
  return audited(sys, 'self-update --rollback', { from: active, to: prev }, async () => {
    if (sys.dryRun) return { from: active, to: prev, changed: true, ...(migrated ? { undone_commits: undone } : {}) };
    await switchCurrent(sys, prev);
    if (migrated) {
      await restoreEtc(sys, last!.pre_commit!, `hangar: rollback de ${active} a ${prev}`);
      await restoreStateCopy(sys, last!.state_backup);
    }
    // Las plantillas de la versión anterior: lo hace su propio binario.
    const regen = await mutate(sys, bin(sys, prev), ['internal', 'regenerate', '--json'], { timeoutMs: 600_000 });
    if (regen.exitCode !== 0) sys.log.warn(`la versión ${prev} no pudo regenerar los vhosts: ${regen.stderr.trim()}`);
    tool.previous = active;
    tool.history.push({ from: active, to: prev, at: sys.now().toISOString(), kind: 'rollback', result: 'ok' });
    await writeToolState(sys, tool);
    await restartPanel(sys);
    return { from: active, to: prev, changed: true, ...(migrated ? { undone_commits: undone } : {}) };
  });
}

export interface VersionInfo {
  active: string;
  latest?: string;
  update_available: boolean;
  source?: string;
  installed: string[];
  previous?: string;
  error?: string;
}

/** `hangar version`: siempre consulta el origen. Con `remember` (--refresh) guarda el resultado, que es lo que muestra el panel (D-125). */
export async function versionInfo(sys: Sys, model: ConfigModel | undefined, opts: { remember?: boolean } = {}): Promise<VersionInfo> {
  const active = await activeVersion(sys);
  const installed = await installedVersions(sys);
  const previous = (await readToolState(sys)).previous;
  const base = { active, installed, ...(previous ? { previous } : {}) };
  const source = model ? await updateSource(sys, model).catch(() => undefined) : undefined;
  if (!source) return { ...base, update_available: false };
  const sourceText = source.kind === 'github' ? `github:${source.repo}` : `dir:${source.dir}`;
  const memory = await readDoctorMemory(sys);
  try {
    const latest = opts.remember ? await refreshVersionCheck(sys, source, memory).finally(() => writeDoctorMemory(sys, memory)) : await latestVersion(sys, source);
    return { ...base, source: sourceText, ...(latest ? { latest } : {}), update_available: Boolean(latest && isValidVersion(active) && compareVersions(latest, active) > 0) };
  } catch (e) {
    return { ...base, source: sourceText, update_available: false, error: (e as Error).message };
  }
}

// ---------------------------------------------------------------------------
// Actualizar desde el panel (D-109)
// ---------------------------------------------------------------------------

/** Por qué el panel no puede aplicar una versión (undefined: sí puede). Solo finales, de la misma mayor y más nuevas. */
export function panelUpdateBlock(active: string, target: string): string | undefined {
  if (!isValidVersion(target)) return `versión inválida: ${target}`;
  const to = parseVersion(target);
  if (to.pre !== undefined) return 'el panel solo instala versiones finales; una candidata se instala con hangar self-update';
  if (!isValidVersion(active)) return `la versión activa (${active}) no permite comparar: actualiza con hangar self-update`;
  if (compareVersions(target, active) <= 0) return `hangar ${active} ya está al día`;
  if (to.major !== parseVersion(active).major) return `es una versión mayor (${active} → ${target}): lee la guía de migración y actualiza con hangar self-update`;
  return undefined;
}

export interface UpdateNotice {
  latest: string;
  checked_at: string;
  /** Motivo por el que el panel no la aplica: una mayor o una candidata. */
  blocked?: string;
}

export interface UpdateLookup {
  /** Última consulta que funcionó. */
  checked_at?: string;
  /** La consulta más nueva falló. */
  error?: string;
  error_at?: string;
}

/** Cuándo se buscó una versión nueva por última vez y si falló (D-125). No consulta la red. */
export async function updateLookup(sys: Sys): Promise<UpdateLookup> {
  const { version_check: check, version_error: fail } = await readDoctorMemory(sys);
  return { ...(check ? { checked_at: check.at } : {}), ...(fail ? { error: fail.error, error_at: fail.at } : {}) };
}

/** Aviso de versión nueva según la última consulta de doctor (una vez al día). No consulta la red. */
export async function updateNotice(sys: Sys): Promise<UpdateNotice | undefined> {
  const check = (await readDoctorMemory(sys)).version_check;
  if (!check?.latest || !isValidVersion(check.latest)) return undefined;
  const active = await activeVersion(sys);
  if (isValidVersion(active) && compareVersions(check.latest, active) <= 0) return undefined;
  const blocked = panelUpdateBlock(active, check.latest);
  return { latest: normalizeVersion(check.latest), checked_at: check.at, ...(blocked ? { blocked } : {}) };
}

export interface BackgroundUpdate {
  from: string;
  to: string;
  unit: string;
  started: boolean;
}

export const UPDATE_UNIT_PREFIX = 'hangar-self-update-';

/**
 * `hangar self-update <versión> --background`: la lanza como una unidad de systemd aparte y
 * vuelve enseguida. self-update reinicia el panel al terminar; si corriera dentro del panel,
 * se cortaría a sí misma. El resultado queda en audit.log y en `hangar version`.
 */
export async function startBackgroundUpdate(sys: Sys, versionArg: string): Promise<BackgroundUpdate> {
  const to = normalizeVersion(versionArg);
  const from = await activeVersion(sys);
  const blocked = panelUpdateBlock(from, to);
  if (blocked) throw new ForbiddenError(blocked);
  const running = await query(sys, 'systemctl', ['list-units', `${UPDATE_UNIT_PREFIX}*`, '--state=active,activating', '--no-legend', '--plain']);
  if (running.stdout.trim()) throw new HangarError('ya hay una actualización de hangar en curso');
  const unit = `${UPDATE_UNIT_PREFIX}${sys.now().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`;
  const actor = /^panel:([a-z][a-z0-9._-]{1,31})$/.exec(sys.actor)?.[1];
  const args = [
    `--unit=${unit}`,
    '--collect',
    '--quiet',
    '--setenv=HANGAR_ORIGIN=panel',
    ...(actor ? [`--setenv=HANGAR_ACTOR=${actor}`] : []),
    ...(sys.ip && /^[0-9a-fA-F.:]{2,45}$/.test(sys.ip) ? [`--setenv=HANGAR_ACTOR_IP=${sys.ip}`] : []),
    bin(sys, from),
    'self-update',
    to,
    '--yes',
  ];
  return audited(sys, 'self-update start', { from, to, unit }, async () => {
    const r = await mutate(sys, 'systemd-run', args, { timeoutMs: 30_000 }, `actualizar hangar a ${to}`);
    if (r.exitCode !== 0) throw new HangarError(`no se pudo lanzar la actualización: ${r.stderr.trim()}`);
    return { from, to, unit, started: !sys.dryRun };
  });
}
