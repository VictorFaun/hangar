/** Formatos de fecha, tamaño y releases para mostrar. */
const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto', style: 'short' });
const dtf = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium', timeStyle: 'short' });

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const s = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(s);
  if (abs < 60) return 'recién';
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 86_400 * 30) return rtf.format(Math.round(s / 86_400), 'day');
  return rtf.format(Math.round(s / (86_400 * 30)), 'month');
}

export function when(iso: string | undefined): string {
  return iso ? dtf.format(new Date(iso)) : '—';
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

export function duration(ms: number | undefined): string {
  if (ms === undefined) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function uptime(s: number): string {
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  return d > 0 ? `${d} d ${h} h` : `${h} h ${Math.floor((s % 3600) / 60)} min`;
}

/** 20261216-114233-4f9c2a1 → { date: '16-12 11:42', sha: '4f9c2a1' } */
export function releaseParts(r: string | undefined): { date: string; sha: string } {
  const m = r ? /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-([0-9a-f]+)$/.exec(r) : null;
  if (!m) return { date: r ?? '—', sha: '' };
  return { date: `${m[3]}-${m[2]} ${m[4]}:${m[5]}`, sha: m[7]! };
}

export type Tone = 'ok' | 'warn' | 'bad' | 'idle';

export function stateTone(state: string): Tone {
  if (['online', 'activa'].includes(state)) return 'ok';
  if (['en pausa', 'stopped', 'detenida'].includes(state)) return 'idle';
  if (['launching', 'reiniciando'].includes(state)) return 'warn';
  return 'bad';
}

export function resultTone(result: string | undefined): Tone {
  if (!result || result === 'ok') return 'ok';
  if (result === 'reverted') return 'warn';
  return 'bad';
}

export const RESULT_TEXT: Record<string, string> = {
  ok: 'correcto',
  reverted: 'revertido',
  failed: 'falló',
  migration_failed: 'migración falló',
  error: 'error',
};

export const KIND_TEXT: Record<string, string> = { deploy: 'Deploy', promote: 'Promoción', rollback: 'Rollback' };
export const ORIGIN_TEXT: Record<string, string> = { ci: 'CI', cli: 'Terminal', panel: 'Panel', cron: 'Programado' };

export function envOrder(env: string): number {
  return ({ prod: 0, qa: 1, demo: 2, dev: 3 } as Record<string, number>)[env] ?? 9;
}
