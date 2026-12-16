import { Component, computed, inject, signal, type OnDestroy, type OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText } from '../api';
import { ago, releaseParts, resultTone, RESULT_TEXT, stateTone, uptime, when } from '../format';
import type { AppGroup, StatusRow, SystemInfo } from '../types';
import { Icon } from '../ui/icon';

interface Row {
  app: string;
  project: boolean;
  env: string;
  component?: string;
  unit: StatusRow;
}

interface Group {
  name: string;
  project: boolean;
  rows: Row[];
  problems: number;
}

type Filter = 'all' | 'problems' | 'paused';

@Component({
  selector: 'hangar-home',
  imports: [RouterLink, Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Inicio</h1>
        <div class="sub">
          @if (sys(); as s) {
            {{ s.hostname }} · {{ s.versions.os ?? 'Linux' }} · encendido hace {{ uptime(s.uptime_s) }}
          } @else {
            Estado del servidor y de todas las apps
          }
        </div>
      </div>
      <span class="updated faint">{{ updatedText() }}</span>
      <button (click)="load()" [disabled]="loading()">
        @if (loading()) {
          <span class="spinner"></span>
        } @else {
          <hangar-icon name="refresh" />
        }
        Actualizar
      </button>
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      <div class="summary">
        <div class="card stat server">
          <div class="stat-head"><span class="label">Servidor</span><hangar-icon name="server" class="faint" /></div>
          @if (sys(); as s) {
            @for (m of meters(s); track m.label) {
              <div class="meter">
                <span class="m-label">{{ m.label }}</span>
                <div class="bar"><i [style.width.%]="m.value" [class]="level(m.value)"></i></div>
                <span class="m-val num">{{ m.value }}%</span>
              </div>
              <span class="m-hint num">{{ m.hint }}</span>
            }
          } @else {
            <div class="skeleton" style="height: 74px"></div>
          }
        </div>

        <div class="card stat">
          <div class="stat-head"><span class="label">Entornos</span><hangar-icon name="layers" class="faint" /></div>
          <span class="big num">{{ rows().length }}<small> en {{ apps().length }} apps</small></span>
          <div class="counts">
            <span><i class="dot ok"></i>{{ counts().online }} activos</span>
            <span><i class="dot"></i>{{ counts().paused }} en pausa</span>
            <span [class.warn-text]="counts().problems > 0"><i class="dot" [class.warn]="counts().problems > 0"></i>{{ counts().problems }} con problemas</span>
          </div>
        </div>

        <div class="card stat">
          <div class="stat-head"><span class="label">Último deploy</span><hangar-icon name="rocket" class="faint" /></div>
          @if (latest(); as l) {
            <span class="big">{{ ago(l.unit.last_deploy) }}</span>
            <a class="latest" [routerLink]="['/apps', l.app]" [queryParams]="{ env: l.env, unit: l.component, tab: 'deploys' }">
              <span class="mono">{{ l.unit.ref }}</span>
              <span class="pill {{ resultTone(l.unit.last_result) }}">{{ resultText[l.unit.last_result ?? 'ok'] }}</span>
            </a>
          } @else {
            <span class="big faint">—</span>
          }
        </div>

        <div class="card stat">
          <div class="stat-head"><span class="label">Versiones</span><hangar-icon name="cpu" class="faint" /></div>
          @if (sys(); as s) {
            <dl class="versions">
              <dt>Hangar</dt><dd class="mono">{{ s.versions.hangar }}</dd>
              <dt>Node</dt><dd class="mono">{{ s.versions.node_tool }}</dd>
              <dt>Nginx</dt><dd class="mono">{{ s.versions.nginx ?? '—' }}</dd>
            </dl>
          }
        </div>
      </div>

      @for (p of problems(); track p.unit.ref) {
        <div class="notice problem">
          <hangar-icon name="alert" [size]="18" />
          <div>
            <strong>{{ p.unit.ref }}</strong>: el último deploy ({{ ago(p.unit.last_deploy) }})
            {{ p.unit.last_result === 'reverted' ? 'no pasó el healthcheck y se revirtió solo a la release anterior.' : 'falló; la release anterior sigue activa.' }}
          </div>
          <a class="go" [routerLink]="['/apps', p.app]" [queryParams]="{ env: p.env, unit: p.component, tab: 'deploys' }">Ver deploys <hangar-icon name="chevron" [size]="14" /></a>
        </div>
      }

      <div class="card section">
        <div class="card-head">
          <h2>Apps</h2>
          <div class="tools">
            <div class="search">
              <hangar-icon name="search" [size]="15" />
              <input placeholder="Buscar app o dominio" [value]="query()" (input)="query.set($any($event.target).value)" aria-label="Buscar" />
            </div>
            <div class="segmented">
              <button [class.active]="filter() === 'all'" (click)="filter.set('all')">Todas</button>
              <button [class.active]="filter() === 'problems'" (click)="filter.set('problems')">Con problemas @if (counts().problems) {<span class="badge">{{ counts().problems }}</span>}</button>
              <button [class.active]="filter() === 'paused'" (click)="filter.set('paused')">En pausa</button>
            </div>
          </div>
        </div>
        @if (loading() && apps().length === 0) {
          <div class="pad"><div class="skeleton" style="height: 220px"></div></div>
        } @else if (groups().length === 0) {
          <div class="empty">
            @if (apps().length === 0) {
              No hay apps registradas. Crea una con <span class="mono">hangar new</span>.
            } @else {
              Nada coincide con el filtro.
            }
          </div>
        } @else {
          <table class="grid">
            <thead>
              <tr>
                <th>Entorno</th>
                <th>Dominio</th>
                <th>Release activa</th>
                <th>Estado</th>
                <th>Recursos</th>
                <th>Último deploy</th>
              </tr>
            </thead>
            @for (g of groups(); track g.name) {
              <tbody>
                <tr class="app-row clickable" (click)="openApp(g.name)">
                  <td colspan="6">
                    <div class="app-head">
                      <span class="app-ic">{{ g.name.slice(0, 1).toUpperCase() }}</span>
                      <strong>{{ g.name }}</strong>
                      @if (g.project) {
                        <span class="tag project">proyecto</span>
                      }
                      <span class="faint">{{ g.rows.length }} {{ g.rows.length === 1 ? 'entorno' : 'entornos' }}</span>
                      <span class="spacer"></span>
                      <span class="open">Abrir <hangar-icon name="chevron" [size]="14" /></span>
                    </div>
                  </td>
                </tr>
                @for (r of g.rows; track r.unit.ref) {
                  <tr class="clickable unit" [class.row-warn]="resultTone(r.unit.last_result) === 'warn'" [class.row-bad]="resultTone(r.unit.last_result) === 'bad'" (click)="open(r)">
                    <td class="nowrap">
                      <span class="tag env-{{ r.env }}">{{ r.env }}</span>
                      @if (r.component) {
                        <span class="comp">{{ r.component }}</span>
                      }
                    </td>
                    <td>
                      <span class="kind">{{ r.unit.type === 'api' ? 'API' : 'WEB' }}</span>
                      <span class="domain">{{ r.unit.domain }}</span>
                    </td>
                    <td class="nowrap">
                      <span class="mono sha">{{ rel(r.unit.release).sha }}</span>
                      <span class="faint"> {{ rel(r.unit.release).date }}</span>
                    </td>
                    <td class="nowrap">
                      <span class="pill {{ stateTone(r.unit.state) }}">{{ r.unit.state }}</span>
                      @if (r.unit.restarts) {
                        <span class="restarts" title="Reinicios de PM2">↻ {{ r.unit.restarts }}</span>
                      }
                    </td>
                    <td class="nowrap num">
                      @if (r.unit.cpu !== undefined) {
                        <span class="res"><span class="mini"><i [style.width.%]="r.unit.cpu"></i></span>{{ r.unit.cpu }}%</span>
                        <span class="faint"> · {{ r.unit.memory_mb }} MB</span>
                      } @else {
                        <span class="faint">—</span>
                      }
                    </td>
                    <td class="nowrap" [title]="when(r.unit.last_deploy)">
                      {{ ago(r.unit.last_deploy) }}
                      @if (r.unit.last_result && r.unit.last_result !== 'ok') {
                        <span class="pill plain {{ resultTone(r.unit.last_result) }}">{{ resultText[r.unit.last_result] ?? r.unit.last_result }}</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            }
          </table>
        }
      </div>
    </div>
  `,
  styles: `
    .updated { font-size: 12px; }
    .summary { display: grid; grid-template-columns: 1.35fr 1fr 1fr 0.85fr; gap: 14px; margin-bottom: 18px; }
    .stat { padding: 14px 16px; display: grid; gap: 8px; align-content: start; }
    .stat-head { display: flex; align-items: center; justify-content: space-between; }
    .server { grid-template-columns: auto 1fr auto; column-gap: 12px; row-gap: 0; }
    .server .stat-head { grid-column: 1 / -1; margin-bottom: 6px; }
    .meter { display: contents; }
    .m-label { font-size: 12.5px; color: var(--text-2); font-weight: 560; align-self: center; }
    .m-val { font-weight: 650; font-size: 13px; align-self: center; text-align: right; min-width: 36px; }
    .m-hint { grid-column: 2 / -1; font-size: 11.5px; color: var(--faint); margin: 1px 0 6px; }
    .bar { height: 6px; background: var(--idle-bg); border-radius: 3px; overflow: hidden; align-self: center; }
    .bar i { display: block; height: 100%; background: var(--ok-dot); border-radius: 3px; }
    .bar i.mid { background: var(--warn-dot); }
    .bar i.high { background: var(--bad-dot); }
    .big { font-size: 24px; font-weight: 680; letter-spacing: -0.02em; line-height: 1.15; }
    .big small { font-size: 13px; font-weight: 520; color: var(--muted); letter-spacing: 0; }
    .counts { display: grid; gap: 3px; font-size: 12.5px; color: var(--text-2); }
    .counts span { display: flex; align-items: center; gap: 8px; }
    .warn-text { color: var(--warn) !important; font-weight: 600; }
    .latest { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--text-2); }
    .latest:hover { text-decoration: none; color: var(--text); }
    .versions { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0; }
    .versions dt { color: var(--muted); font-size: 12.5px; }
    .versions dd { margin: 0; text-align: right; }
    .problem { margin-bottom: 10px; align-items: center; }
    .problem > div { flex: 1; }
    .go { display: inline-flex; align-items: center; gap: 2px; font-weight: 600; white-space: nowrap; }
    .tools { display: flex; gap: 10px; align-items: center; }
    .search { position: relative; display: flex; align-items: center; }
    .search hangar-icon { position: absolute; left: 9px; color: var(--faint); }
    .search input { padding-left: 30px; width: 230px; }
    .badge { font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--warn-dot); color: #fff; font-weight: 650; }
    .pad { padding: 16px; }
    tbody + tbody .app-row td { border-top: 6px solid var(--surface-2); }
    .app-row td { background: var(--surface-2); padding: 9px 14px; }
    .app-row:hover td { background: var(--surface-hover) !important; }
    .app-head { display: flex; align-items: center; gap: 10px; }
    .app-ic { width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; font-weight: 700; font-size: 12px; background: var(--brand); color: var(--accent); }
    .spacer { flex: 1; }
    .open { display: inline-flex; align-items: center; gap: 2px; color: var(--muted); font-size: 12.5px; font-weight: 560; opacity: 0; transition: opacity 0.12s; }
    .app-row:hover .open { opacity: 1; }
    .unit td:first-child { padding-left: 48px; }
    .comp { margin-left: 7px; font-weight: 600; color: var(--text-2); }
    .kind { display: inline-block; width: 34px; font-size: 10.5px; font-weight: 700; color: var(--faint); letter-spacing: 0.05em; }
    .domain { color: var(--text-2); }
    .sha { color: var(--text); }
    .restarts { margin-left: 6px; font-size: 12px; color: var(--warn); font-weight: 600; }
    .res { display: inline-flex; align-items: center; gap: 7px; }
    .mini { width: 34px; height: 5px; border-radius: 3px; background: var(--idle-bg); overflow: hidden; display: inline-block; }
    .mini i { display: block; height: 100%; background: var(--link); min-width: 2px; }
    @media (max-width: 1100px) { .summary { grid-template-columns: 1fr 1fr; } }
  `,
})
export class HomePage implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly sys = signal<SystemInfo | null>(null);
  protected readonly apps = signal<AppGroup[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly query = signal('');
  protected readonly filter = signal<Filter>('all');
  private readonly updatedAt = signal<Date | null>(null);
  private readonly tick = signal(0);
  private timer?: ReturnType<typeof setInterval>;

  protected readonly rows = computed<Row[]>(() =>
    this.apps().flatMap((a) =>
      a.envs.flatMap((e) =>
        e.units.map((u) => {
          const comp = /\/([a-z0-9]+)@/.exec(u.ref)?.[1];
          return { app: a.name, project: a.project, env: e.env, ...(comp ? { component: comp } : {}), unit: u };
        }),
      ),
    ),
  );
  protected readonly problems = computed(() => this.rows().filter((r) => resultTone(r.unit.last_result) !== 'ok'));
  protected readonly counts = computed(() => {
    const rows = this.rows();
    return {
      online: rows.filter((r) => stateTone(r.unit.state) === 'ok').length,
      paused: rows.filter((r) => stateTone(r.unit.state) === 'idle').length,
      problems: rows.filter((r) => resultTone(r.unit.last_result) !== 'ok' || stateTone(r.unit.state) === 'bad').length,
    };
  });
  protected readonly latest = computed(() => [...this.rows()].sort((a, b) => (b.unit.last_deploy ?? '').localeCompare(a.unit.last_deploy ?? ''))[0]);
  protected readonly groups = computed<Group[]>(() => {
    const q = this.query().trim().toLowerCase();
    const f = this.filter();
    const out: Group[] = [];
    for (const a of this.apps()) {
      const rows = this.rows().filter(
        (r) =>
          r.app === a.name &&
          (!q || r.app.includes(q) || (r.unit.domain ?? '').includes(q)) &&
          (f === 'all' || (f === 'problems' ? resultTone(r.unit.last_result) !== 'ok' || stateTone(r.unit.state) === 'bad' : stateTone(r.unit.state) === 'idle')),
      );
      if (rows.length) out.push({ name: a.name, project: a.project, rows, problems: rows.filter((r) => resultTone(r.unit.last_result) !== 'ok').length });
    }
    return out;
  });
  protected readonly updatedText = computed(() => {
    this.tick();
    const at = this.updatedAt();
    return at ? `Actualizado ${ago(at.toISOString())}` : '';
  });

  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly uptime = uptime;
  protected readonly rel = releaseParts;
  protected readonly stateTone = stateTone;
  protected readonly resultTone = resultTone;
  protected readonly resultText = RESULT_TEXT;

  ngOnInit(): void {
    void this.load();
    this.timer = setInterval(() => {
      this.tick.update((n) => n + 1);
      if (this.tick() % 3 === 0) void this.load();
    }, 10_000);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      const [sys, apps] = await Promise.all([this.api.system(), this.api.apps()]);
      this.sys.set(sys);
      this.apps.set(apps);
      this.updatedAt.set(new Date());
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  meters(s: SystemInfo): { label: string; value: number; hint: string }[] {
    const cpu = Math.min(100, Math.round(((s.load[0] ?? 0) / Math.max(1, s.cpus)) * 100));
    return [
      { label: 'CPU', value: cpu, hint: `carga ${s.load.map((n) => n.toFixed(2)).join(' · ')} · ${s.cpus} núcleos` },
      { label: 'RAM', value: s.memory.percent, hint: `${(s.memory.used_mb / 1024).toFixed(1)} de ${(s.memory.total_mb / 1024).toFixed(1)} GB` },
      ...(s.disk ? [{ label: 'Disco', value: s.disk.percent, hint: `${s.disk.used_gb} de ${s.disk.total_gb} GB` }] : []),
    ];
  }

  level(p: number): string {
    return p >= 90 ? 'high' : p >= 75 ? 'mid' : '';
  }

  openApp(app: string): void {
    void this.router.navigate(['/apps', app]);
  }

  open(r: Row): void {
    void this.router.navigate(['/apps', r.app], { queryParams: { env: r.env, unit: r.component } });
  }
}
