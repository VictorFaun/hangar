/**
 * Modo demo (HANGAR_PANEL_DEMO=1): responde como hangar con datos de ejemplo, para desarrollar
 * el panel y sacar capturas sin servidor. Nunca se usa en producción: main.ts lo rechaza si
 * corre como el usuario del sistema "panel".
 */
import { HangarCallError, type AuditEntry, type BackupFile, type DeployRecord, type HangarRunner, type LogStream, type PanelActor, type ReleaseRow, type StatusRow, type SystemInfo } from '@hangar/core';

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

/** Lo que cambian las acciones del panel en la demo (vive mientras corre el proceso). */
interface UnitChanges {
  /** Release activa elegida con rollback o promote. */
  current?: string;
  /** Deploys, rollbacks y promociones hechos en la demo, el más nuevo primero. */
  records: DeployRecord[];
  applied: string[];
  pending: string[];
}

export class DemoHangarRunner implements HangarRunner {
  private readonly units = UNITS.map((u) => ({ ...u }));
  private readonly changes = new Map<string, UnitChanges>();
  private readonly snapshots: BackupFile[] = [];
  private readonly log: AuditEntry[] = [];
  /** Las releases se calculan desde un instante fijo: sus nombres no cambian mientras corre. */
  private readonly t0: Date;

  constructor(private readonly now: () => Date = () => new Date()) {
    this.t0 = now();
  }

  private unit(ref: string): DemoUnit {
    const u = this.units.find((x) => x.ref === ref || x.ref === `${ref}@prod`);
    if (!u) throw new HangarCallError(`no existe ${ref}`, 3);
    return u;
  }

  private ch(ref: string): UnitChanges {
    let c = this.changes.get(ref);
    if (!c) {
      const u = this.unit(ref);
      const api = u.type === 'api';
      c = { records: [], applied: api ? ['001-inicial.sql', '002-clientes.sql', '003-pedidos.sql', '004-indices.sql'] : [], pending: api && ref.endsWith('@qa') ? ['005-pedidos-estado.sql'] : [] };
      this.changes.set(ref, c);
    }
    return c;
  }

  /** Historial generado (sin lo hecho en la demo). */
  private baseDeploys(u: DemoUnit): DeployRecord[] {
    const out: DeployRecord[] = [];
    let ago = u.ago;
    for (let i = 0; i < 8; i++) {
      const sha = SHAS[(i + u.ref.length) % SHAS.length]!;
      const result: DeployRecord['result'] = i === 0 ? u.result : i === 3 ? 'migration_failed' : 'ok';
      out.push({
        release: release(this.t0, ago, sha),
        commit: sha,
        ...(u.branch ? { branch: u.branch } : {}),
        at: iso(this.t0, ago),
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

  private deploys(ref: string): DeployRecord[] {
    const u = this.unit(ref);
    return [...this.ch(u.ref).records, ...this.baseDeploys(u)];
  }

  private releases(ref: string): ReleaseRow[] {
    const u = this.unit(ref);
    const list = this.baseDeploys(u)
      .filter((d) => d.result === 'ok' || d.result === 'reverted')
      .slice(0, 5);
    const current = this.ch(u.ref).current ?? (list[0]!.result === 'reverted' ? list[1]!.release : list[0]!.release);
    return list.map((d) => ({
      release: d.release,
      date: `${d.at.slice(0, 10)} ${d.at.slice(11, 19)} UTC`,
      commit: d.commit!,
      ...(d.branch ? { branch: d.branch } : {}),
      current: d.release === current,
    }));
  }

  private currentRelease(ref: string): string {
    return this.releases(ref).find((r) => r.current)!.release;
  }

  private status(app?: string): StatusRow[] {
    return this.units
      .filter((u) => !app || u.ref.startsWith(`${app}@`) || u.ref.startsWith(`${app}/`))
      .map((u) => {
        const last = this.ch(u.ref).records[0];
        return {
          ref: u.ref,
          type: u.type,
          domain: u.domain,
          ...(u.port ? { port: u.port } : {}),
          release: this.currentRelease(u.ref),
          state: u.state,
          ...(u.cpu !== undefined && u.state === 'online' ? { cpu: u.cpu, memory_mb: u.mem, restarts: u.restarts } : {}),
          last_deploy: last?.at ?? iso(this.t0, u.ago),
          last_result: last?.result ?? u.result,
        };
      });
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
    const t = this.t0;
    const files: BackupFile[] = this.snapshots.filter((f) => !app || f.ref.startsWith(app));
    for (const u of this.units.filter((x) => x.type === 'api' && (!app || x.ref.startsWith(app)))) {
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

  private audit(args: string[]): AuditEntry[] {
    const t = this.t0;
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
    const all = [...this.log, ...rows.map(([m, origin, user, command, a, result, error]) => ({ ts: iso(t, m), origin, user, command, args: a, result, ...(error ? { error } : {}) }))];
    const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const app = opt('--app');
    const origin = opt('--origin');
    const user = opt('--user');
    const command = opt('--command');
    return all.filter((e) => {
      const ref = String(e.args.ref ?? e.args.app ?? '');
      return (!app || ref === app || ref.startsWith(`${app}@`) || ref.startsWith(`${app}/`)) && (!origin || e.origin === origin) && (!user || e.user === user) && (!command || e.command === command);
    });
  }

  private show(ref: string): Record<string, unknown> {
    const u = this.unit(ref);
    return {
      ref,
      type: u.type,
      domain: u.domain,
      branch: u.branch ?? null,
      deploy: u.branch ? 'auto' : 'manual',
      protected: ref.endsWith('@prod'),
      ...(u.type === 'api' ? { node: 24, port: u.port, instances: ref.endsWith('@prod') ? 2 : 1, memory_limit: '300M', healthcheck: '/health', database: ref.replace(/[@/-]/g, '_') } : { spa: true }),
      nginx: { max_body_size: '20m', proxy_timeout: '60s', ...(ref.endsWith('@qa') ? { basic_auth: true } : {}) },
      keep_releases: 5,
    };
  }

  // ------------------------------------------------------------------------ acciones

  private record(actor: PanelActor, command: string, args: Record<string, unknown>): void {
    this.log.unshift({ ts: this.now().toISOString(), origin: 'panel', user: `panel:${actor.username}`, command, args, result: 'ok', ip: actor.ip });
  }

  private activate(ref: string, rel: string, kind: DeployRecord['kind'], actor: PanelActor, from?: string): void {
    const u = this.unit(ref);
    const c = this.ch(u.ref);
    c.current = rel;
    c.records.unshift({ release: rel, commit: rel.slice(-7), ...(u.branch ? { branch: u.branch } : {}), at: this.now().toISOString(), result: 'ok', origin: 'panel', actor: `panel:${actor.username}`, duration_ms: 4_200, kind, ...(from ? { message: `desde ${from}` } : {}) });
  }

  private act(args: string[], actor: PanelActor): unknown {
    const [cmd, a1, a2] = args;
    switch (cmd) {
      case 'rollback': {
        const list = this.releases(a1!);
        const idx = list.findIndex((r) => r.current);
        const target = a2 && a2 !== '--json' ? a2 : list[idx + 1]?.release;
        if (!target || !list.some((r) => r.release === target)) throw new HangarCallError('no hay una release anterior guardada', 3);
        if (target === list[idx]!.release) throw new HangarCallError(`${target} ya es la release activa`, 5);
        this.activate(a1!, target, 'rollback', actor);
        this.record(actor, 'rollback', { ref: a1, release: target });
        return { ref: a1, release: target, previous: list[idx]!.release };
      }
      case 'pause':
      case 'resume': {
        const u = this.unit(a1!);
        u.state = cmd === 'pause' ? 'en pausa' : u.type === 'api' ? 'online' : 'activa';
        if (cmd === 'resume' && u.cpu === undefined && u.type === 'api') Object.assign(u, { cpu: 1, mem: 104, restarts: 0 });
        this.record(actor, cmd, { ref: a1 });
        return { ref: a1, state: u.state };
      }
      case 'restart': {
        const u = this.unit(a1!);
        if (u.type !== 'api') throw new HangarCallError(`${a1} es una web estática: no tiene proceso que reiniciar`, 2);
        if (u.state !== 'online') throw new HangarCallError(`${a1} está en pausa: reactívalo primero`, 5);
        this.record(actor, 'restart', { ref: a1 });
        return { ref: a1, restarted: true };
      }
      case 'promote': {
        const from = args[args.indexOf('--from') + 1]!;
        const to = args[args.indexOf('--to') + 1]!;
        const refs = this.units.filter((u) => u.ref === `${a1}@${from}` || u.ref.startsWith(`${a1}/`) && u.ref.endsWith(`@${from}`));
        if (refs.length === 0) throw new HangarCallError(`${a1} no tiene el entorno ${from}`, 3);
        const done = refs.map((src) => {
          const dst = src.ref.replace(`@${from}`, `@${to}`);
          this.unit(dst);
          const rel = this.currentRelease(src.ref);
          this.activate(dst, rel, 'promote', actor, from);
          return { ref: dst, release: rel };
        });
        this.record(actor, 'promote', { app: a1, from, to });
        return done;
      }
      case 'migrate': {
        const c = this.ch(this.unit(a1!).ref);
        if (args.includes('--status')) return { release: this.currentRelease(a1!), active: true, tool: 'sql', applied: c.applied.map((name, i) => ({ name, applied_at: iso(this.t0, 60 * 24 * (30 - i * 6)) })), pending: c.pending };
        const ran = c.pending.splice(0);
        c.applied.push(...ran);
        if (ran.length) this.snapshots.unshift({ ref: this.unit(a1!).ref, kind: 'snapshot', file: `pre-${this.currentRelease(a1!)}.sql.gz`, size: 2_100_000, at: this.now().toISOString() });
        this.record(actor, 'migrate', { ref: a1 });
        return { ref: a1, ran, ...(ran.length ? { snapshot: 'pre-migración' } : {}) };
      }
      case 'db': {
        const ref = a2!;
        const u = this.unit(ref);
        if (u.type !== 'api') throw new HangarCallError(`${ref} no tiene base de datos`, 2);
        if (a1 === 'reset') {
          if (ref.endsWith('@prod')) throw new HangarCallError(`${ref} es protegido`, 4);
          this.record(actor, 'db reset', { ref });
          return { ref, migrations: this.ch(u.ref).applied, seeded: true };
        }
        const stamp = this.now().toISOString().replace(/[-:]/g, '').slice(0, 15);
        const file = `manual-${stamp}.sql.gz`;
        this.snapshots.unshift({ ref: u.ref, kind: 'snapshot', file, size: 2_300_000, at: this.now().toISOString() });
        this.record(actor, 'db backup', { ref });
        return { ref, file };
      }
      default:
        throw new Error(`demo: comando no simulado: ${cmd}`);
    }
  }

  async json<T>(args: string[], actor: PanelActor): Promise<T> {
    const [cmd, a1] = args;
    const reads = ['system', 'status', 'releases', 'deploys', 'show', 'audit'];
    const isRead = reads.includes(cmd!) || (cmd === 'backup' && a1 === 'list') || (cmd === 'migrate' && args.includes('--status'));
    // Las acciones tardan un poco, para ver el estado "trabajando" en la interfaz.
    await new Promise((r) => setTimeout(r, isRead ? 60 : 900));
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
          return this.audit(args);
        default:
          return this.act(args, actor);
      }
    })();
    return data as T;
  }

  stream(args: string[], _actor: PanelActor, onLine: (line: string) => void): LogStream {
    const ref = args[1] ?? '';
    const nginx = args.includes('--nginx');
    const t = this.now();
    const sample = nginx
      ? [
          '100.64.0.7 - - "GET /api/productos?pagina=2 HTTP/2.0" 200 4211 "-" 0.041',
          '100.64.0.7 - - "POST /api/carrito HTTP/2.0" 201 312 "-" 0.087',
          '181.43.2.10 - - "GET /health HTTP/1.1" 200 15 "-" 0.002',
          '181.43.2.10 - - "POST /api/pagos HTTP/2.0" 502 166 "-" 1.203',
        ]
      : [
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
