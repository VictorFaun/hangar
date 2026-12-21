/**
 * `hangar report` (D-111): informe completo del servidor en un solo texto, para revisarlo o
 * compartirlo cuando algo falla. Junta doctor, las apps con su estado, la conexión con GitHub, los
 * backups y los errores recientes de la auditoría. No cambia nada (salvo la memoria de doctor, que
 * ya escribe) y nunca incluye contraseñas, llaves ni valores de .env.
 *
 * `hangar doctor` es la versión corta: solo las revisiones.
 */
import path from 'node:path';
import { listSecurity } from './security';
import { readAudit, type AuditEntry } from './audit';
import { loadConfig, type ConfigModel } from './config/load';
import { listDeployKeys } from './deploykeys';
import { formatDoctor, runDoctor, type DoctorReport } from './doctor';
import { backupList, systemInfo, type SystemInfo } from './insights';
import { status, type StatusRow } from './ops';
import type { Sys } from './sys';
import { readWorkflowRecords } from './workflows';
import { WORKFLOW_REVISION } from './ci';

/** Días hacia atrás que cubren los errores recientes. */
export const REPORT_ERROR_DAYS = 7;
const REPORT_ERROR_LIMIT = 15;

export interface ReportApp {
  name: string;
  project: boolean;
  repo?: string;
  /** Tiene llaves de deploy propias (D-110). */
  own_keys: boolean;
  /** Último deploy que llegó desde GitHub, con la revisión de su workflow. */
  github?: { at: string; revision: number };
  envs: StatusRow[];
}

export interface ServerReport {
  generated_at: string;
  server?: string;
  ok: boolean;
  counts: { errors: number; warnings: number; ok: number };
  system: SystemInfo;
  modules: string[];
  config_issues: string[];
  doctor: DoctorReport;
  apps: ReportApp[];
  backups?: { at: string; ok: boolean; remote_ok?: boolean };
  backup_remote: boolean;
  alerts?: string;
  /** Medidas de seguridad (D-112): activa o no, y lo elegido (auto, on, off). */
  security?: { id: string; title: string; active: boolean; setting: string }[];
  recent_errors: Pick<AuditEntry, 'ts' | 'origin' | 'user' | 'command' | 'args' | 'result' | 'error'>[];
  /** Solo las revisiones de doctor, como texto (lo que muestra `hangar doctor`). */
  summary: string;
  /** El informe completo como texto (lo que muestra `hangar report`). */
  text: string;
}

function refOfArgs(args: Record<string, unknown>): string {
  for (const k of ['ref', 'app', 'project', 'name']) if (typeof args[k] === 'string') return args[k];
  return '';
}

async function appsOf(sys: Sys, model: ConfigModel): Promise<ReportApp[]> {
  const rows = await status(sys, model).catch(() => [] as StatusRow[]);
  const keys = await listDeployKeys(sys).catch(() => []);
  const records = await readWorkflowRecords(sys).catch(() => ({}));
  return [...model.apps.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => {
      const repos = [...new Set(a.units.map((u) => u.repo).filter((r): r is string => Boolean(r)))];
      const last = Object.entries(records)
        .filter(([ref, r]) => ref.split(/[@/]/)[0] === a.name && typeof r.at === 'string')
        .sort(([, x], [, y]) => y.at.localeCompare(x.at))[0];
      return {
        name: a.name,
        project: a.isProject,
        ...(repos.length > 0 ? { repo: repos.join(', ') } : {}),
        own_keys: keys.some((k) => k.app === a.name),
        ...(last ? { github: { at: last[1].at, revision: last[1].revision } } : {}),
        envs: rows.filter((r) => r.ref.startsWith(`${a.name}@`) || r.ref.startsWith(`${a.name}/`)),
      };
    });
}

/** Arma el informe. Una parte que falla queda vacía: el informe sale igual. */
export async function serverReport(sys: Sys): Promise<ServerReport> {
  const model = await loadConfig(sys.paths).catch(() => undefined);
  const doctor = await runDoctor(sys);
  const system = await systemInfo(sys);
  const apps = model ? await appsOf(sys, model) : [];
  const backups = model ? (await backupList(sys, model).catch(() => undefined))?.last_run : undefined;
  const since = sys.now().getTime() - REPORT_ERROR_DAYS * 86_400_000;
  const recent = (await readAudit(sys, { limit: 5000 }).catch(() => [] as AuditEntry[]))
    .filter((e) => e.result !== 'ok' && Date.parse(e.ts) >= since)
    .reverse()
    .slice(0, REPORT_ERROR_LIMIT)
    .map(({ ts, origin, user, command, args, result, error }) => ({ ts, origin, user, command, args, result, ...(error ? { error } : {}) }));
  const counts = {
    errors: doctor.checks.filter((c) => c.level === 'error').length,
    warnings: doctor.checks.filter((c) => c.level === 'warning').length,
    ok: doctor.checks.filter((c) => c.level === 'ok').length,
  };
  const server = model?.server;
  const security = model ? await listSecurity(sys).catch(() => undefined) : undefined;
  const base: Omit<ServerReport, 'text'> = {
    generated_at: sys.now().toISOString(),
    ...(server ? { server: server.server.name } : {}),
    ok: doctor.ok,
    counts,
    system,
    modules: Object.entries(server?.modules ?? {})
      .filter(([, on]) => on)
      .map(([m]) => (m === 'panel' && server?.panel?.access ? `panel (${server.panel.access})` : m))
      .sort(),
    config_issues: (model?.issues ?? []).map((i) => `${i.level === 'error' ? 'error' : 'aviso'}: ${path.basename(i.file)}${i.line ? `:${i.line}` : ''} ${i.message}`),
    doctor,
    apps,
    ...(backups ? { backups } : {}),
    backup_remote: Boolean(server?.backups?.remote),
    ...(server?.alerts?.channel ? { alerts: server.alerts.channel } : {}),
    ...(security ? { security: security.measures.map(({ id, title, active, setting }) => ({ id, title, active, setting })) } : {}),
    recent_errors: recent,
    summary: formatDoctor(doctor),
  };
  return { ...base, text: formatReport(base) };
}

const day = (iso: string) => iso.slice(0, 16).replace('T', ' ');

function since(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} días`;
}

function uptime(s: number): string {
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  return d > 0 ? `${d} d ${h} h` : `${h} h ${Math.floor((s % 3600) / 60)} min`;
}

/** El informe como texto plano: cabe en un mensaje y se lee sin formato. */
export function formatReport(r: Omit<ServerReport, 'text'>): string {
  const now = Date.parse(r.generated_at);
  const s = r.system;
  const v = s.versions;
  const out: string[] = [];
  out.push(`Informe de hangar · ${r.server ?? s.hostname} · ${day(r.generated_at)} UTC`);
  out.push(`hangar ${v.hangar} · Node ${v.node_tool}${v.nginx ? ` · nginx ${v.nginx}` : ''}${v.os ? ` · ${v.os}` : ''}`);
  out.push(
    `Encendido ${uptime(s.uptime_s)} · ${s.cpus} CPU · carga ${s.load.join(' ')} · RAM ${s.memory.percent} % de ${(s.memory.total_mb / 1024).toFixed(1)} GB${s.disk ? ` · disco ${s.disk.percent} % de ${s.disk.total_gb} GB` : ''}`,
  );
  out.push(`Módulos: ${r.modules.length > 0 ? r.modules.join(', ') : 'ninguno'} · alertas: ${r.alerts ?? 'sin canal'} · copia externa: ${r.backup_remote ? 'sí' : 'no'}`);
  if (s.update) out.push(`Versión nueva disponible: ${s.update.latest}`);

  out.push('', `== Revisión: ${r.counts.errors} ${r.counts.errors === 1 ? 'problema' : 'problemas'}, ${r.counts.warnings} ${r.counts.warnings === 1 ? 'aviso' : 'avisos'}, ${r.counts.ok} bien ==`);
  const ordered = [...r.doctor.checks].sort((a, b) => rank(a.level) - rank(b.level));
  out.push(formatDoctor({ ...r.doctor, checks: ordered }));

  if (r.config_issues.length > 0) out.push('', '== Configuración ==', ...r.config_issues);

  out.push('', `== Apps (${r.apps.length}) ==`);
  if (r.apps.length === 0) out.push('No hay apps registradas.');
  for (const a of r.apps) {
    const gh = a.github ? `último deploy desde GitHub ${since(a.github.at, now)}${a.github.revision < WORKFLOW_REVISION ? ` (workflow antiguo, revisión ${a.github.revision})` : ''}` : 'sin deploys desde GitHub';
    out.push(`${a.name}${a.project ? ' (proyecto)' : ''} · ${a.repo ?? 'sin repo'} · ${a.own_keys ? 'llaves propias' : 'sin llaves propias'} · ${gh}`);
    for (const e of a.envs) {
      const parts = [e.state];
      if (e.domain) parts.push(e.domain);
      if (e.port) parts.push(`puerto ${e.port}`);
      if (e.release) parts.push(`release ${e.release}`);
      if (e.restarts !== undefined) parts.push(`${e.restarts} reinicios`);
      if (e.memory_mb !== undefined) parts.push(`${e.memory_mb} MB`);
      if (e.last_deploy) parts.push(`último deploy ${e.last_result ?? ''} ${since(e.last_deploy, now)}`.replace('  ', ' '));
      out.push(`  ${e.ref}: ${parts.join(' · ')}`);
    }
  }

  if (r.security) {
    const label = { auto: 'lo recomendado', on: 'activada a propósito', off: 'apagada a propósito' } as Record<string, string>;
    out.push('', '== Seguridad ==');
    for (const m of r.security) out.push(`${m.active ? '✓' : '·'} ${m.title}: ${m.active ? 'activa' : 'inactiva'} (${label[m.setting] ?? m.setting})`);
  }

  out.push('', '== Backups ==');
  out.push(r.backups ? `Último: ${day(r.backups.at)} ${r.backups.ok ? 'bien' : 'con errores'}${r.backups.remote_ok === undefined ? '' : ` · copia externa ${r.backups.remote_ok ? 'bien' : 'falló'}`}` : 'Todavía no corre ningún backup.');

  out.push('', `== Errores de los últimos ${REPORT_ERROR_DAYS} días ==`);
  if (r.recent_errors.length === 0) out.push('Ninguno.');
  for (const e of r.recent_errors) {
    const ref = refOfArgs(e.args);
    out.push(`${day(e.ts)} ${e.command}${ref ? ` ${ref}` : ''} (${e.origin}, ${e.user}): ${e.result === 'reverted' ? 'revertido' : 'error'}${e.error ? `: ${e.error}` : ''}`);
  }
  out.push('', 'Sin contraseñas, llaves ni valores de .env.');
  return out.join('\n');
}

function rank(level: string): number {
  return level === 'error' ? 0 : level === 'warning' ? 1 : 2;
}
