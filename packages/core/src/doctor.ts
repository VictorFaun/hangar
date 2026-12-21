/** `hangar doctor`: revisiones de salud del servidor. */
import { APPS_USER, DEPLOY_USER, unitCertName } from './naming';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { hasErrors, loadConfig, type ConfigModel } from './config/load';
import { exists, readLink, readText, writeFile } from './fsx';
import { diagnosePort, hintFor, readTail } from './hints';
import { idOf } from './vars';
import { sendAlert, type Alert, type AlertDelivery } from './alerts';
import { readBackupStatus } from './backups';
import { certExpiry, certMode, certPaths } from './certs';
import type { ResolvedEnv, ServerConfig } from './config/types';
import { checkDomains, dnsCheckEnabled } from './dns';
import { outdatedWorkflows } from './workflows';
import { nginxTest } from './nginx/apply';
import { pm2List } from './pm2';
import { readState, type UnitState } from './state';
import { activeVersion, latestVersion, updateSource } from './updates';
import { compareVersions, isValidVersion } from './version';
import { chosenOff, listSecurity, type MeasureId } from './security';
import { query, type Sys } from './sys';

export type CheckLevel = 'ok' | 'warning' | 'error';

export interface CheckResult {
  id: string;
  level: CheckLevel;
  message: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: CheckResult[];
}

export type DoctorCheck = (sys: Sys, ctx: DoctorContext) => Promise<CheckResult[]>;

export interface DoctorContext {
  model?: ConfigModel;
  /** Memoria entre ejecuciones (reinicios vistos, última alerta, última versión consultada). */
  memory: DoctorMemory;
}

export interface DoctorMemory {
  restarts?: Record<string, number>;
  alerted?: { ids: string[]; at: string };
  version_check?: { at: string; latest?: string };
}

const ok = (id: string, message: string): CheckResult => ({ id, level: 'ok', message });
const warn = (id: string, message: string): CheckResult => ({ id, level: 'warning', message });
const err = (id: string, message: string): CheckResult => ({ id, level: 'error', message });

async function userExists(sys: Sys, user: string): Promise<boolean> {
  const passwd = (await readText(sys.paths.join('etc/passwd'))) ?? '';
  return passwd.split('\n').some((l) => l.startsWith(`${user}:`));
}

async function serviceActive(sys: Sys, service: string): Promise<boolean> {
  const r = await query(sys, 'systemctl', ['is-active', '--quiet', service]);
  return r.exitCode === 0;
}

async function modeOf(file: string): Promise<number | undefined> {
  try {
    return (await fs.stat(file)).mode & 0o777;
  } catch {
    return undefined;
  }
}

export const installChecks: DoctorCheck = async (sys, ctx) => {
  const p = sys.paths;
  const out: CheckResult[] = [];

  const current = await readLink(p.optCurrent);
  out.push(current ? ok('tool', `hangar activo: ${current}`) : err('tool', `no existe ${p.optCurrent}`));
  const node = await readLink(`${p.runtime}/current`);
  out.push(node ? ok('runtime', `Node de la herramienta: ${node}`) : err('runtime', `no existe ${p.runtime}/current`));

  if (ctx.model) {
    out.push(hasErrors(ctx.model.issues) ? err('config', 'la configuración tiene errores: corre hangar validate') : ok('config', 'configuración válida'));
  }

  for (const u of [APPS_USER, DEPLOY_USER]) out.push((await userExists(sys, u)) ? ok(`user-${u}`, `usuario ${u}`) : err(`user-${u}`, `falta el usuario ${u}`));
  const admin = ctx.model?.server.server.admin_user;
  if (admin) out.push((await userExists(sys, admin)) ? ok('user-admin', `usuario ${admin}`) : err('user-admin', `falta el usuario ${admin}`));

  const dirs: [string, number][] = [
    [p.etc, 0o755],
    [p.secrets, 0o711],
    [p.varLib, 0o770],
    [p.srv, 0o755],
    [p.backups, 0o750],
  ];
  for (const [dir, mode] of dirs) {
    const m = await modeOf(dir);
    if (m === undefined) out.push(err('dirs', `falta ${dir}`));
    else if (m !== mode) out.push(warn('dirs', `${dir} tiene permisos ${m.toString(8)} (se esperaba ${mode.toString(8)})`));
  }
  if (!out.some((c) => c.id === 'dirs')) out.push(ok('dirs', 'carpetas y permisos'));

  out.push((await exists(`${p.etc}/.git`)) ? ok('etc-git', '/etc/hangar es un repo git') : err('etc-git', '/etc/hangar no es un repo git'));

  const keys = (await readText(`${p.deployHome}/.ssh/authorized_keys`)) ?? '';
  const scopes = ['standard', 'protected'].filter((s) => keys.includes(`--scope=${s}"`));
  out.push(scopes.length === 2 ? ok('deploy-keys', 'llaves de deploy standard y protected') : err('deploy-keys', 'faltan llaves de deploy en authorized_keys'));

  out.push((await exists(p.sudoersFile)) ? ok('sudoers', 'regla de sudoers de ci-gate') : err('sudoers', `falta ${p.sudoersFile}`));
  out.push((await exists(p.cronFile)) ? ok('cron', 'tareas programadas') : err('cron', `falta ${p.cronFile}`));
  out.push(...(await sshChecks(sys, ctx.model?.server, admin)));

  const server = ctx.model?.server;
  const services = ['nginx', `pm2-${APPS_USER}`];
  if (!chosenOff(server, 'fail2ban')) services.splice(1, 0, 'fail2ban');
  if (server?.modules?.mysql !== false) services.push('mysql');
  for (const s of services) out.push((await serviceActive(sys, s)) ? ok(`svc-${s}`, `${s} activo`) : err(`svc-${s}`, `${s} no está activo`));
  if (chosenOff(server, 'fail2ban')) out.push(ok('svc-fail2ban', 'fail2ban apagado (elegido en Seguridad)'));

  const ufw = await query(sys, 'ufw', ['status']);
  const ufwOn = /Status: active/.test(ufw.stdout);
  out.push(
    ufwOn
      ? ok('ufw', 'firewall activo')
      : chosenOff(server, 'firewall')
        ? ok('ufw', 'firewall apagado (elegido en Seguridad)')
        : err('ufw', 'el firewall (ufw) no está activo: actívalo en Seguridad o con hangar security set firewall on'),
  );

  const t = await nginxTest(sys);
  out.push(t.ok ? ok('nginx-config', 'nginx -t correcto') : err('nginx-config', `nginx -t falló: ${t.output}`));
  return out;
};



/** El resultado de doctor como texto, igual en la terminal, en el informe y en el panel. */
export function formatDoctor(report: DoctorReport): string {
  return [
    ...report.checks.map((c) => `${c.level === 'ok' ? '✓' : c.level === 'warning' ? '!' : '✗'} ${c.message}`),
    report.ok ? (report.checks.some((c) => c.level === 'warning') ? 'Todo funciona, con avisos que revisar.' : 'Todo en orden.') : 'Hay problemas que revisar.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Memoria de doctor (/var/lib/hangar/doctor.json)
// ---------------------------------------------------------------------------

export async function readDoctorMemory(sys: Sys): Promise<DoctorMemory> {
  const text = await readText(sys.paths.doctorStateFile);
  if (!text?.trim()) return {};
  try {
    return JSON.parse(text) as DoctorMemory;
  } catch {
    return {};
  }
}

export async function writeDoctorMemory(sys: Sys, m: DoctorMemory): Promise<void> {
  await writeFile(sys, sys.paths.doctorStateFile, `${JSON.stringify(m, null, 2)}\n`, { mode: 0o640 });
}

// ---------------------------------------------------------------------------
// Revisiones de operación (plan 1.7)
// ---------------------------------------------------------------------------

export const LIMITS = { diskError: 80, diskWarning: 70, ramError: 90, ramWarning: 80, certError: 7, certWarning: 21, restarts: 3, backupHours: 26 };

async function appliedUnits(sys: Sys, ctx: DoctorContext): Promise<{ u: ResolvedEnv; s: UnitState }[]> {
  if (!ctx.model) return [];
  const state = await readState(sys);
  return [...ctx.model.apps.values()].flatMap((a) => a.units).flatMap((u) => (state.units[u.vhost] ? [{ u, s: state.units[u.vhost]! }] : []));
}

export const certChecks: DoctorCheck = async (sys, ctx) => {
  if (!ctx.model) return [];
  const mode = certMode(ctx.model.server);
  const out: CheckResult[] = [];
  for (const { u, s } of await appliedUnits(sys, ctx)) {
    if (!u.domain) continue;
    const paths = s.cert_name ? certPaths(sys, 'letsencrypt', s.cert_name) : certPaths(sys, mode, unitCertName(u.vhost));
    if (!(await exists(paths.fullchain))) {
      out.push(err(`cert-${u.vhost}`, `${u.ref}: no existe el certificado ${paths.fullchain}`));
      continue;
    }
    const expiry = await certExpiry(sys, paths.fullchain);
    if (!expiry) continue;
    const days = Math.floor((expiry.getTime() - sys.now().getTime()) / 86_400_000);
    if (days < LIMITS.certError) out.push(err(`cert-${u.vhost}`, `${u.ref}: el certificado vence en ${days} días (${u.domain})`));
    else if (days < LIMITS.certWarning && mode !== 'self-signed') out.push(warn(`cert-${u.vhost}`, `${u.ref}: el certificado vence en ${days} días: revisa que certbot renueve`));
  }
  if (out.length === 0) out.push(ok('certs', 'certificados vigentes'));
  return out;
};

/** Uso de disco (%) de las carpetas que importan. */
export function parseDf(stdout: string): { mount: string; percent: number }[] {
  return stdout
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((c) => c.length >= 6)
    .map((c) => ({ mount: c[5]!, percent: Number(c[4]!.replace('%', '')) }))
    .filter((d) => Number.isFinite(d.percent));
}

export function parseMeminfo(text: string): { total: number; available: number } | undefined {
  const get = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
  const total = get('MemTotal');
  const available = get('MemAvailable');
  return Number.isFinite(total) && Number.isFinite(available) && total > 0 ? { total, available } : undefined;
}

export const resourceChecks: DoctorCheck = async (sys) => {
  const out: CheckResult[] = [];
  const df = await query(sys, 'df', ['-P', '-k', '/', '/var', '/srv']);
  const seen = new Set<string>();
  for (const d of parseDf(df.stdout)) {
    if (seen.has(d.mount)) continue;
    seen.add(d.mount);
    if (d.percent >= LIMITS.diskError) out.push(err('disk', `disco ${d.mount} al ${d.percent} %`));
    else if (d.percent >= LIMITS.diskWarning) out.push(warn('disk', `disco ${d.mount} al ${d.percent} %`));
  }
  if (!out.some((c) => c.id === 'disk') && seen.size > 0) out.push(ok('disk', `disco bajo ${LIMITS.diskWarning} %`));
  const mem = parseMeminfo((await readText(sys.paths.join('proc/meminfo'))) ?? '');
  if (mem) {
    const used = Math.round(((mem.total - mem.available) / mem.total) * 100);
    if (used >= LIMITS.ramError) out.push(err('ram', `RAM al ${used} %`));
    else if (used >= LIMITS.ramWarning) out.push(warn('ram', `RAM al ${used} %`));
    else out.push(ok('ram', `RAM al ${used} %`));
  }
  return out;
};

export const processChecks: DoctorCheck = async (sys, ctx) => {
  const units = (await appliedUnits(sys, ctx)).filter(({ u, s }) => u.type === 'api' && s.current && !s.paused);
  if (units.length === 0) return [];
  const procs = new Map((await pm2List(sys)).map((p) => [p.name, p]));
  const before = ctx.memory.restarts ?? {};
  const now: Record<string, number> = {};
  const out: CheckResult[] = [];
  for (const { u } of units) {
    const p = procs.get(u.vhost);
    if (!p) {
      out.push(err(`proc-${u.vhost}`, `${u.ref}: el proceso ${u.vhost} no existe en PM2`));
      continue;
    }
    if (p.status !== 'online') out.push(err(`proc-${u.vhost}`, `${u.ref}: el proceso está ${p.status}`));
    now[u.vhost] = p.restarts;
    const prev = before[u.vhost];
    if (prev !== undefined && p.restarts - prev >= LIMITS.restarts) out.push(err(`restarts-${u.vhost}`, `${u.ref}: se reinició ${p.restarts - prev} veces desde la última revisión`));
  }
  ctx.memory.restarts = now;
  if (out.length === 0) out.push(ok('processes', `${units.length} proceso(s) en línea`));
  return out;
};

/** Horas en que un error del log de la app todavía se considera reciente. */
const RECENT_LOG_HOURS = 24;

/**
 * Las APIs en línea responden su healthcheck (un intento), y su log de errores reciente no muestra
 * problemas conocidos. Si el error es conocido, el mensaje trae la ayuda (D-095).
 */
export const healthChecks: DoctorCheck = async (sys, ctx) => {
  const units = (await appliedUnits(sys, ctx)).filter(({ u, s }) => u.type === 'api' && s.current && !s.paused && s.port);
  if (units.length === 0) return [];
  const out: CheckResult[] = [];
  for (const { u, s } of units) {
    let status: number | undefined;
    let body = '';
    let failure: string | undefined;
    try {
      const res = await sys.net.fetch(`http://127.0.0.1:${s.port}${u.healthcheck}`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      status = res.status;
      if (status !== 200) body = (await res.text().catch(() => '')).slice(0, 2000);
    } catch (e) {
      failure = (e as Error).message;
    }
    const log = path.join(sys.paths.logsDir(idOf(u)), 'error.log');
    const stat = await fs.stat(log).catch(() => undefined);
    const recent = stat && sys.now().getTime() - stat.mtime.getTime() < RECENT_LOG_HOURS * 3_600_000;
    const logHint = recent ? hintFor(await readTail(log, 16 * 1024)) : undefined;
    if (status !== 200) {
      const why = status ? `respondió ${status}` : `no respondió (${failure ?? 'sin detalle'})`;
      const hint = hintFor(body) ?? logHint ?? (status ? undefined : await diagnosePort(sys, u.vhost, s.port!));
      out.push(err(`health-${u.vhost}`, `${u.ref}: el healthcheck ${u.healthcheck} ${why}${hint ? `: ${hint}` : ''}`));
    } else if (logHint) {
      out.push(warn(`applog-${u.vhost}`, `${u.ref}: el log de errores de las últimas ${RECENT_LOG_HOURS} horas muestra un problema conocido: ${logHint}`));
    }
  }
  if (out.length === 0) out.push(ok('health', `${units.length} API(s) responden su healthcheck`));
  return out;
};

export const backupChecks: DoctorCheck = async (sys, ctx) => {
  if (!ctx.model) return [];
  const status = await readBackupStatus(sys);
  const out: CheckResult[] = [];
  if (status.ok === false) out.push(err('backups', `el último backup falló: ${status.errors.slice(0, 3).join('; ')}`));
  if (ctx.model.server.backups?.remote && status.remote && !status.remote.ok) out.push(err('backups-remote', `la copia externa falló: ${status.remote.error ?? 'sin detalle'}`));
  const limit = LIMITS.backupHours * 3_600_000;
  for (const { u, s } of await appliedUnits(sys, ctx)) {
    if (!s.database || !u.backups.daily || ctx.model.server.modules?.mysql === false) continue;
    const last = status.units[u.vhost]?.at;
    const since = last ? sys.now().getTime() - new Date(last).getTime() : undefined;
    const created = s.created_at ? sys.now().getTime() - new Date(s.created_at).getTime() : Infinity;
    if ((since === undefined && created > limit) || (since !== undefined && since > limit)) {
      out.push(err(`backup-${u.vhost}`, `${u.ref}: sin backup diario en las últimas ${LIMITS.backupHours} horas`));
    }
  }
  if (out.length === 0) out.push(ok('backups', 'backups al día'));
  return out;
};

export const dnsChecks: DoctorCheck = async (sys, ctx) => {
  if (!ctx.model || !dnsCheckEnabled(ctx.model.server)) return [];
  const domains = [...new Set((await appliedUnits(sys, ctx)).flatMap(({ u }) => (u.domain ? [u.domain, ...u.aliases] : [])))];
  if (domains.length === 0) return [];
  const failed = (await checkDomains(sys, ctx.model.server, domains)).filter((c) => !c.ok);
  return failed.length === 0 ? [ok('dns', `${domains.length} dominio(s) apuntan al servidor`)] : failed.map((f) => warn(`dns-${f.domain}`, `${f.domain} no apunta a este servidor (${f.addresses.join(', ') || 'sin registros'})`));
};

/** Avisa si hay una versión nueva. Consulta el origen como máximo una vez al día. */
export const versionCheck: DoctorCheck = async (sys, ctx) => {
  if (!ctx.model) return [];
  const source = await updateSource(sys, ctx.model).catch(() => undefined);
  if (!source) return [];
  const cached = ctx.memory.version_check;
  let latest = cached?.latest;
  if (!cached || sys.now().getTime() - new Date(cached.at).getTime() > 86_400_000) {
    try {
      latest = await latestVersion(sys, source);
      ctx.memory.version_check = { at: sys.now().toISOString(), ...(latest ? { latest } : {}) };
    } catch {
      return [warn('version', 'no se pudo consultar la última versión de hangar')];
    }
  }
  const active = await activeVersion(sys);
  if (latest && isValidVersion(active) && compareVersions(latest, active) > 0) return [warn('version', `hay una versión nueva de hangar: ${latest} (activa ${active}). Revisa con hangar self-update ${latest} --check`)];
  return [ok('version', `hangar ${active} al día`)];
};

// ---------------------------------------------------------------------------
// Alertas de doctor (cron cada hora)
// ---------------------------------------------------------------------------

export const REALERT_HOURS = 24;

export interface DoctorAlertResult {
  sent: boolean;
  reason: string;
  deliveries: AlertDelivery[];
}

/**
 * `hangar doctor --alert`: avisa si hay errores nuevos (o los mismos, una vez al día) y avisa
 * cuando se resuelven. Así una alerta por hora no se repite mientras nada cambia.
 */
export async function doctorAlert(sys: Sys, server: ServerConfig, report: DoctorReport): Promise<DoctorAlertResult> {
  const memory = await readDoctorMemory(sys);
  const errors = report.checks.filter((c) => c.level === 'error');
  const ids = [...new Set(errors.map((c) => c.id))].sort();
  const prev = memory.alerted;
  const same = prev && prev.ids.length === ids.length && prev.ids.every((id, i) => id === ids[i]);
  const stale = prev && sys.now().getTime() - new Date(prev.at).getTime() > REALERT_HOURS * 3_600_000;
  let alert: Alert | undefined;
  let reason: string;
  if (ids.length > 0 && (!same || stale)) {
    alert = { subject: `${errors.length} problema(s)`, lines: errors.map((c) => `✗ ${c.message}`) };
    reason = same ? 'recordatorio diario' : 'problemas nuevos';
  } else if (ids.length === 0 && prev && prev.ids.length > 0) {
    alert = { subject: 'todo en orden de nuevo', lines: ['Los problemas de la alerta anterior se resolvieron.'] };
    reason = 'resuelto';
  } else {
    reason = ids.length > 0 ? 'ya se avisó' : 'sin problemas';
  }
  if (!alert) return { sent: false, reason, deliveries: [] };
  const deliveries = await sendAlert(sys, server, alert);
  if (!sys.dryRun && deliveries.some((d) => d.ok)) {
    memory.alerted = { ids, at: sys.now().toISOString() };
    await writeDoctorMemory(sys, memory);
  }
  return { sent: deliveries.some((d) => d.ok), reason, deliveries };
}

/** Revisiones registradas. */
/** Apps cuyo último deploy llegó con un workflow antiguo (D-107). */
export const workflowCheck: DoctorCheck = async (sys, ctx) => {
  if (!ctx.model) return [];
  const known = new Set([...ctx.model.apps.values()].flatMap((a) => a.units.map((u) => u.ref)));
  const old = (await outdatedWorkflows(sys)).filter((ref) => known.has(ref));
  if (old.length === 0) return [];
  const apps = [...new Set(old.map((ref) => ref.split(/[@/]/)[0]!))];
  return apps.map((app) => warn('workflows', `${app} despliega con un workflow antiguo: corre hangar ci setup ${app} y reemplaza el archivo en su repo`));
};

export const DOCTOR_CHECKS: DoctorCheck[] = [installChecks, certChecks, resourceChecks, processChecks, healthChecks, backupChecks, dnsChecks, versionCheck, workflowCheck];

/**
 * Corre las revisiones. `baseline` (lo usa cron, con --alert) guarda los reinicios vistos para la
 * próxima revisión; una consulta a mano o desde el panel no la mueve, así no se come los
 * reinicios que la alerta de cron tiene que ver.
 */
export async function runDoctor(sys: Sys, checks: DoctorCheck[] = DOCTOR_CHECKS, opts: { baseline?: boolean } = {}): Promise<DoctorReport> {
  let model: ConfigModel | undefined;
  try {
    model = await loadConfig(sys.paths);
  } catch {
    model = undefined;
  }
  const memory = await readDoctorMemory(sys);
  const seen = memory.restarts;
  const results: CheckResult[] = [];
  for (const check of checks) {
    try {
      results.push(...(await check(sys, { ...(model ? { model } : {}), memory })));
    } catch (e) {
      results.push(err('doctor', `una revisión falló: ${(e as Error).message}`));
    }
  }
  if (!opts.baseline) {
    if (seen) memory.restarts = seen;
    else delete memory.restarts;
  }
  if (!sys.dryRun) await writeDoctorMemory(sys, memory);
  return { ok: !results.some((r) => r.level === 'error'), checks: results };
}

/**
 * SSH: la contraseña y root (D-112). Si una medida se apagó a propósito no es un aviso; si está en
 * auto y no está activa, se explica por qué (sin llave del admin, hangar no la activa: no deja a nadie fuera).
 */
async function sshChecks(sys: Sys, server: ServerConfig | undefined, admin: string | undefined): Promise<CheckResult[]> {
  if (!server || !admin) return [];
  const r = await query(sys, 'sshd', ['-T']);
  if (r.exitCode !== 0) {
    const hardened = (await exists(sys.paths.sshDropin)) || (await exists(sys.paths.sshDropinOld));
    return [hardened ? ok('ssh', 'SSH endurecido') : warn('ssh', 'SSH sin endurecer (falta 01-hangar.conf): revísalo en Seguridad o con hangar security')];
  }
  const st = await listSecurity(sys);
  const pick = (id: MeasureId) => st.measures.find((m) => m.id === id)!;
  const pending = [pick('ssh_keys_only'), pick('ssh_root_key_only')].filter((m) => !m.active && m.setting !== 'off');
  if (pending.length === 0) {
    const chosen = [pick('ssh_keys_only'), pick('ssh_root_key_only')].filter((m) => !m.active).map((m) => m.title.toLowerCase());
    return [ok('ssh', chosen.length > 0 ? `SSH: apagado a propósito en Seguridad: ${chosen.join(' y ')}` : 'SSH endurecido: solo con llave y root sin contraseña')];
  }
  return [warn('ssh', `SSH sin endurecer (${pending.map((m) => m.title.toLowerCase()).join('; ')}). ${pending[0]!.note ?? ''} Se elige en Seguridad o con hangar security.`.replace(/\s+/g, ' ').trim())];
}
