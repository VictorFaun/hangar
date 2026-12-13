/** `hangar doctor`: revisiones de salud del servidor. */
import * as fs from 'node:fs/promises';
import { hasErrors, loadConfig, type ConfigModel } from './config/load';
import { exists, readLink, readText } from './fsx';
import { nginxTest } from './nginx/apply';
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

  for (const u of ['apps', 'deploy']) out.push((await userExists(sys, u)) ? ok(`user-${u}`, `usuario ${u}`) : err(`user-${u}`, `falta el usuario ${u}`));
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
  out.push(
    (await exists(p.join('etc/ssh/sshd_config.d/99-hardening.conf'))) ? ok('ssh', 'SSH endurecido') : warn('ssh', 'SSH sin endurecer (falta 99-hardening.conf)'),
  );

  const services = ['nginx', 'fail2ban', 'pm2-apps'];
  if (ctx.model?.server.modules?.mysql !== false) services.push('mysql');
  for (const s of services) out.push((await serviceActive(sys, s)) ? ok(`svc-${s}`, `${s} activo`) : err(`svc-${s}`, `${s} no está activo`));

  const ufw = await query(sys, 'ufw', ['status']);
  out.push(/Status: active/.test(ufw.stdout) ? ok('ufw', 'firewall activo') : err('ufw', 'el firewall (ufw) no está activo'));

  const t = await nginxTest(sys);
  out.push(t.ok ? ok('nginx-config', 'nginx -t correcto') : err('nginx-config', `nginx -t falló: ${t.output}`));
  return out;
};

/** Revisiones registradas. M8 agrega certificados, disco, RAM, procesos, backups y versión. */
export const DOCTOR_CHECKS: DoctorCheck[] = [installChecks];

export async function runDoctor(sys: Sys, checks: DoctorCheck[] = DOCTOR_CHECKS): Promise<DoctorReport> {
  let model: ConfigModel | undefined;
  try {
    model = await loadConfig(sys.paths);
  } catch {
    model = undefined;
  }
  const results: CheckResult[] = [];
  for (const check of checks) {
    try {
      results.push(...(await check(sys, { ...(model ? { model } : {}) })));
    } catch (e) {
      results.push(err('doctor', `una revisión falló: ${(e as Error).message}`));
    }
  }
  return { ok: !results.some((r) => r.level === 'error'), checks: results };
}
