/**
 * Modo demo (HANGAR_PANEL_DEMO=1): responde como hangar con datos de ejemplo, para desarrollar
 * el panel y sacar capturas sin servidor. Nunca se usa en producción: main.ts lo rechaza si
 * corre como el usuario del sistema "panel".
 */
import type { AuditEntry, BackupFile, DeployRecord, HangarRunner, LogStream, PanelActor, ReleaseRow, StatusRow, SystemInfo } from '@hangar/core';

const DAY = 86_400_000;

function iso(base: Date, minutesAgo: number): string {
  return new Date(base.getTime() - minutesAgo * 60_000).toISOString();
}

function release(base: Date, minutesAgo: number, sha: string): string {
  const d = new Date(base.getTime() - minutesAgo * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${sha}`;
}

interface DemoUnit {
  ref: string;
  type: 'api' | 'static';
  domain: string;
  port?: number;
  state: string;
  cpu?: number;
  mem?: number;
  restarts?: number;
  /** Minutos desde el último deploy. */
  ago: number;
  result: DeployRecord['result'];
  branch?: string;
}

const UNITS: DemoUnit[] = [
  { ref: 'api-tienda@prod', type: 'api', domain: 'api.tienda.cl', port: 3001, state: 'online', cpu: 3, mem: 142, restarts: 0, ago: 60 * 26, result: 'ok', branch: 'main' },
  { ref: 'api-tienda@qa', type: 'api', domain: 'qa-api.tienda.cl', port: 3002, state: 'online', cpu: 1, mem: 118, restarts: 0, ago: 42, result: 'reverted', branch: 'qa' },
  { ref: 'api-tienda@demo', type: 'api', domain: 'demo-api.tienda.cl', port: 3003, state: 'online', cpu: 0, mem: 96, restarts: 0, ago: 60 * 50, result: 'ok' },
  { ref: 'api-tienda@dev', type: 'api', domain: 'dev-api.tienda.cl', port: 3004, state: 'en pausa', ago: 60 * 24 * 9, result: 'ok', branch: 'develop' },
  { ref: 'web-tienda@prod', type: 'static', domain: 'tienda.cl', state: 'activa', ago: 60 * 27, result: 'ok', branch: 'main' },
  { ref: 'web-tienda@qa', type: 'static', domain: 'qa.tienda.cl', state: 'activa', ago: 95, result: 'ok', branch: 'qa' },
  { ref: 'clinica/api@prod', type: 'api', domain: 'api.clinica.cl', port: 3010, state: 'online', cpu: 6, mem: 210, restarts: 4, ago: 60 * 72, result: 'ok', branch: 'main' },
  { ref: 'clinica/web@prod', type: 'static', domain: 'clinica.cl', state: 'activa', ago: 60 * 72, result: 'ok', branch: 'main' },
  { ref: 'clinica/api@qa', type: 'api', domain: 'qa-api.clinica.cl', port: 3011, state: 'online', cpu: 1, mem: 130, restarts: 0, ago: 60 * 5, result: 'ok', branch: 'qa' },
  { ref: 'clinica/web@qa', type: 'static', domain: 'qa.clinica.cl', state: 'activa', ago: 60 * 5, result: 'ok', branch: 'qa' },
  { ref: 'landing@prod', type: 'static', domain: 'thedifference.cl', state: 'activa', ago: 60 * 24 * 21, result: 'ok', branch: 'main' },
];

const SHAS = ['4f9c2a1', 'b71e0d3', '9a3c5e7', 'e02d8f4', '5c6b1a9', 'd4e7f20', '1b8a3c6', '7f2e9d5'];

export class DemoHangarRunner implements HangarRunner {
  constructor(private readonly now: () => Date = () => new Date()) {}

  private unit(ref: string): DemoUnit | undefined {
    return UNITS.find((u) => u.ref === ref || u.ref === `${ref}@prod`);
  }

  private status(app?: string): StatusRow[] {
    const t = this.now();
    return UNITS.filter((u) => !app || u.ref.startsWith(`${app}@`) || u.ref.startsWith(`${app}/`)).map((u) => ({
      ref: u.ref,
      type: u.type,
      domain: u.domain,
      ...(u.port ? { port: u.port } : {}),
      release: release(t, u.result === 'reverted' ? u.ago + 60 * 20 : u.ago, SHAS[u.ref.length % SHAS.length]!),
      state: u.state,
      ...(u.cpu !== undefined ? { cpu: u.cpu, memory_mb: u.mem, restarts: u.restarts } : {}),
      last_deploy: iso(t, u.ago),
      last_result: u.result,
    }));
  }

  private deploys(ref: string): DeployRecord[] {
    const u = this.unit(ref);
    if (!u) return [];
    const t = this.now();
    const out: DeployRecord[] = [];
    let ago = u.ago;
    for (let i = 0; i < 8; i++) {
      const sha = SHAS[(i + u.ref.length) % SHAS.length]!;
      const result: DeployRecord['result'] = i === 0 ? u.result : i === 3 ? 'migration_failed' : 'ok';
      out.push({
        release: release(t, ago, sha),
        commit: sha,
        ...(u.branch ? { branch: u.branch } : {}),
        at: iso(t, ago),
        result,
        origin: i === 2 ? 'panel' : 'ci',
        actor: i === 2 ? 'panel:victor' : 'deploy',
        duration_ms: 38_000 + ((i * 7919) % 50_000),
        kind: i === 2 ? 'rollback' : i === 5 && u.ref.endsWith('@prod') ? 'promote' : 'deploy',
        ...(result === 'reverted' ? { message: 'healthcheck /health respondió 503: se volvió a la release anterior' } : {}),
        ...(result === 'migration_failed' ? { message: 'la migración 007-indices.sql falló; la release anterior sigue activa' } : {}),
      });
      ago += 60 * (6 + ((i * 13) % 40));
    }
    return out;
  }

  private releases(ref: string): ReleaseRow[] {
    return this.deploys(ref)
      .filter((d) => d.result === 'ok' || d.result === 'reverted')
      .slice(0, 5)
      .map((d, i, all) => ({
        release: d.release,
        date: `${d.at.slice(0, 10)} ${d.at.slice(11, 19)} UTC`,
        commit: d.commit!,
        ...(d.branch ? { branch: d.branch } : {}),
        current: all[0]!.result === 'reverted' ? i === 1 : i === 0,
      }));
  }

  private system(): SystemInfo {
    return {
      hostname: 'hostinger1',
      uptime_s: 41 * 86_400 + 5 * 3600,
      load: [0.42, 0.37, 0.31],
      cpus: 2,
      memory: { total_mb: 7_940, used_mb: 3_210, percent: 40 },
      disk: { total_gb: 98.3, used_gb: 41.7, percent: 42 },
      versions: { hangar: '1.0.0', node_tool: '26.15.0', nginx: '1.24.0', os: 'Ubuntu 24.04.3 LTS' },
    };
  }

  private backups(app?: string): { files: BackupFile[]; last_run: { at: string; ok: boolean; remote_ok: boolean } } {
    const t = this.now();
    const files: BackupFile[] = [];
    for (const u of UNITS.filter((x) => x.type === 'api' && (!app || x.ref.startsWith(app)))) {
      if (!u.ref.endsWith('@prod')) {
        files.push({ ref: u.ref, kind: 'snapshot', file: `pre-${release(t, u.ago, 'b71e0d3')}.sql.gz`, size: 2_400_000, at: iso(t, u.ago) });
        continue;
      }
      for (let d = 0; d < 7; d++) {
        const day = new Date(t.getTime() - d * DAY).toISOString().slice(0, 10).replaceAll('-', '');
        files.push({ ref: u.ref, kind: 'daily', file: `${day}.sql.gz`, size: 18_300_000 + d * 41_000, at: new Date(t.getTime() - d * DAY - 9 * 3_600_000).toISOString() });
      }
      files.push({ ref: u.ref, kind: 'weekly', file: '20261213.sql.gz', size: 18_100_000, at: iso(t, 60 * 24 * 3) });
      files.push({ ref: u.ref, kind: 'env', file: `${new Date(t.getTime() - DAY).toISOString().slice(0, 10).replaceAll('-', '')}T060000Z-daily.env.age`, size: 1_400, at: iso(t, 60 * 9) });
    }
    files.sort((a, b) => b.at.localeCompare(a.at));
    return { files, last_run: { at: iso(t, 60 * 9), ok: true, remote_ok: true } };
  }

  private audit(): AuditEntry[] {
    const t = this.now();
    const rows: [number, string, string, string, Record<string, unknown>, AuditEntry['result'], string?][] = [
      [42, 'ci', 'deploy', 'deploy', { ref: 'api-tienda@qa', release: release(t, 42, '4f9c2a1') }, 'reverted', 'healthcheck /health respondió 503'],
      [95, 'ci', 'deploy', 'deploy', { ref: 'web-tienda@qa', release: release(t, 95, '9a3c5e7') }, 'ok'],
      [180, 'panel', 'panel:victor', 'rollback', { ref: 'api-tienda@prod' }, 'ok'],
      [60 * 5, 'ci', 'deploy', 'deploy', { ref: 'clinica/api@qa' }, 'ok'],
      [60 * 9, 'cron', 'root', 'backup run', {}, 'ok'],
      [60 * 10, 'cron', 'root', 'config push', { repo: 'git@github.com:mi-org/infra-hostinger1.git' }, 'ok'],
      [60 * 26, 'cli', 'victor', 'promote', { app: 'api-tienda', from: 'qa', to: 'prod' }, 'ok'],
      [60 * 30, 'cli', 'victor', 'vars set', { ref: 'api-tienda@prod', keys: ['STRIPE_KEY'] }, 'ok'],
      [60 * 50, 'cli', 'victor', 'db reset', { ref: 'api-tienda@demo' }, 'ok'],
      [60 * 72, 'ci', 'deploy', 'deploy', { ref: 'clinica/web@prod' }, 'ok'],
      [60 * 24 * 4, 'cli', 'victor', 'apply', { app: 'landing' }, 'ok'],
      [60 * 24 * 9, 'cli', 'victor', 'pause', { ref: 'api-tienda@dev' }, 'ok'],
    ];
    return rows.map(([m, origin, user, command, args, result, error]) => ({ ts: iso(t, m), origin, user, command, args, result, ...(error ? { error } : {}) }));
  }

  private show(ref: string): Record<string, unknown> {
    const u = this.unit(ref);
    return {
      ref,
      type: u?.type,
      domain: u?.domain,
      branch: u?.branch ?? null,
      deploy: u?.branch ? 'auto' : 'manual',
      protected: ref.endsWith('@prod'),
      ...(u?.type === 'api' ? { node: 24, port: u.port, instances: ref.endsWith('@prod') ? 2 : 1, memory_limit: '300M', healthcheck: '/health', database: ref.replace(/[@/-]/g, '_') } : { spa: true }),
      nginx: { max_body_size: '20m', proxy_timeout: '60s', ...(ref.endsWith('@qa') ? { basic_auth: true } : {}) },
      keep_releases: 5,
    };
  }

  async json<T>(args: string[], _actor: PanelActor): Promise<T> {
    await new Promise((r) => setTimeout(r, 60));
    const [cmd, a1] = args;
    const data: unknown = (() => {
      switch (cmd) {
        case 'system':
          return this.system();
        case 'status':
          return this.status(a1);
        case 'releases':
          return this.releases(a1!);
        case 'deploys':
          return { ref: a1, deploys: this.deploys(a1!) };
        case 'show':
          return this.show(a1!);
        case 'backup':
          return this.backups(args[2]);
        case 'audit':
          return this.audit();
        default:
          throw new Error(`demo: comando no simulado: ${cmd}`);
      }
    })();
    return data as T;
  }

  stream(args: string[], _actor: PanelActor, onLine: (line: string) => void): LogStream {
    const ref = args[1] ?? '';
    const t = this.now();
    const sample = [
      'GET /health 200 2ms',
      'GET /api/productos?pagina=2 200 41ms',
      'POST /api/carrito 201 87ms',
      'GET /api/productos/1832 200 12ms',
      'POST /api/pagos 502 1203ms — tiempo de espera del proveedor',
      'GET /api/categorias 200 9ms',
    ];
    for (let i = 0; i < 30; i++) onLine(`${iso(t, 30 - i).slice(0, 19)}Z [${ref}] ${sample[i % sample.length]}`);
    let n = 0;
    const timer = setInterval(() => onLine(`${new Date().toISOString().slice(0, 19)}Z [${ref}] ${sample[n++ % sample.length]}`), 1500);
    let resolve: () => void = () => undefined;
    const done = new Promise<void>((r) => (resolve = r));
    return {
      stop: () => {
        clearInterval(timer);
        resolve();
      },
      done,
    };
  }
}
