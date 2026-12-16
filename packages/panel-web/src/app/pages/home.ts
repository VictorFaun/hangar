import { Component, computed, inject, signal, type OnDestroy, type OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText } from '../api';
import { ago, releaseParts, resultTone, RESULT_TEXT, stateTone, uptime, when } from '../format';
import type { AppGroup, StatusRow, SystemInfo } from '../types';

interface Row {
  app: string;
  project: boolean;
  env: string;
  component?: string;
  unit: StatusRow;
  first: boolean;
}

@Component({
  selector: 'hangar-home',
  imports: [RouterLink],
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1>Inicio</h1>
          <p>
            @if (sys(); as s) {
              {{ s.hostname }} · {{ s.versions.os ?? 'Linux' }} · encendido hace {{ uptime(s.uptime_s) }}
            } @else {
              Estado del servidor y de todas las apps
            }
          </p>
        </div>
        <button (click)="load()" [disabled]="loading()">Actualizar</button>
      </div>

      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      @if (sys(); as s) {
        <div class="stats">
          <div class="card stat">
            <span class="label">CPU</span>
            <span class="value num">{{ cpuPercent(s) }}<small>%</small></span>
            <div class="bar"><i [style.width.%]="cpuPercent(s)" [class]="level(cpuPercent(s))"></i></div>
            <span class="hint num">carga {{ s.load[0]?.toFixed(2) }} · {{ s.cpus }} núcleos</span>
          </div>
          <div class="card stat">
            <span class="label">Memoria</span>
            <span class="value num">{{ s.memory.percent }}<small>%</small></span>
            <div class="bar"><i [style.width.%]="s.memory.percent" [class]="level(s.memory.percent)"></i></div>
            <span class="hint num">{{ (s.memory.used_mb / 1024).toFixed(1) }} de {{ (s.memory.total_mb / 1024).toFixed(1) }} GB</span>
          </div>
          @if (s.disk; as d) {
            <div class="card stat">
              <span class="label">Disco</span>
              <span class="value num">{{ d.percent }}<small>%</small></span>
              <div class="bar"><i [style.width.%]="d.percent" [class]="level(d.percent)"></i></div>
              <span class="hint num">{{ d.used_gb }} de {{ d.total_gb }} GB</span>
            </div>
          }
          <div class="card stat versions">
            <span class="label">Versiones</span>
            <dl>
              <dt>Hangar</dt><dd class="mono">{{ s.versions.hangar }}</dd>
              <dt>Node</dt><dd class="mono">{{ s.versions.node_tool }}</dd>
              <dt>Nginx</dt><dd class="mono">{{ s.versions.nginx ?? '—' }}</dd>
            </dl>
          </div>
        </div>
      }

      @for (p of problems(); track p.unit.ref) {
        <div class="notice">
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 2 1 18h18zM10 8v4M10 14.5v.5" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
          <div>
            <strong>{{ p.unit.ref }}</strong>: el último deploy ({{ ago(p.unit.last_deploy) }})
            {{ p.unit.last_result === 'reverted' ? 'no pasó el healthcheck y se revirtió solo a la release anterior.' : 'falló.' }}
            <a [routerLink]="['/apps', p.app]" [queryParams]="{ env: p.env, unit: p.component, tab: 'deploys' }">Ver deploys</a>
          </div>
        </div>
      }

      <div class="card section">
        <div class="card-head">
          <h2>Apps <span class="faint">· {{ apps().length }} apps, {{ rows().length }} entornos</span></h2>
        </div>
        @if (rows().length === 0 && !loading()) {
          <div class="empty">No hay apps registradas. Crea una con <span class="mono">hangar new</span>.</div>
        } @else {
          <table class="grid">
            <thead>
              <tr>
                <th>App</th>
                <th>Entorno</th>
                <th>Dominio</th>
                <th>Release activa</th>
                <th>Estado</th>
                <th class="r">CPU · RAM</th>
                <th>Último deploy</th>
              </tr>
            </thead>
            <tbody>
              @for (r of rows(); track r.unit.ref) {
                <tr class="clickable" [class.row-warn]="resultTone(r.unit.last_result) === 'warn'" [class.row-bad]="resultTone(r.unit.last_result) === 'bad'" (click)="open(r)">
                  <td [class.group-start]="r.first && !$first">
                    @if (r.first) {
                      <strong>{{ r.app }}</strong>
                      @if (r.project) {
                        <span class="tag proj">proyecto</span>
                      }
                    }
                  </td>
                  <td [class.group-start]="r.first && !$first">
                    <span class="tag env-{{ r.env }}">{{ r.env }}</span>
                    @if (r.component) {
                      <span class="comp">{{ r.component }}</span>
                    }
                  </td>
                  <td [class.group-start]="r.first && !$first">
                    <span class="kind">{{ r.unit.type === 'api' ? 'API' : 'Web' }}</span>
                    {{ r.unit.domain }}
                  </td>
                  <td [class.group-start]="r.first && !$first" class="nowrap">
                    <span class="mono">{{ rel(r.unit.release).sha }}</span>
                    <span class="faint"> · {{ rel(r.unit.release).date }}</span>
                  </td>
                  <td [class.group-start]="r.first && !$first">
                    <span class="pill {{ stateTone(r.unit.state) }}">{{ r.unit.state }}</span>
                    @if (r.unit.restarts) {
                      <span class="restarts" title="Reinicios de PM2">↻ {{ r.unit.restarts }}</span>
                    }
                  </td>
                  <td [class.group-start]="r.first && !$first" class="r num nowrap">
                    @if (r.unit.cpu !== undefined) {
                      {{ r.unit.cpu }}% · {{ r.unit.memory_mb }} MB
                    } @else {
                      <span class="faint">—</span>
                    }
                  </td>
                  <td [class.group-start]="r.first && !$first" class="nowrap" [title]="when(r.unit.last_deploy)">
                    {{ ago(r.unit.last_deploy) }}
                    @if (r.unit.last_result && r.unit.last_result !== 'ok') {
                      <span class="pill plain {{ resultTone(r.unit.last_result) }}">{{ resultText[r.unit.last_result] ?? r.unit.last_result }}</span>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        }
      </div>
    </div>
  `,
  styles: `
    .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-bottom: 20px; }
    .stat { padding: 14px 16px; display: grid; gap: 6px; }
    .label { font-size: 12px; color: var(--muted); font-weight: 560; }
    .value { font-size: 26px; font-weight: 650; line-height: 1.1; }
    .value small { font-size: 15px; color: var(--muted); font-weight: 560; margin-left: 1px; }
    .hint { font-size: 12px; color: var(--muted); }
    .bar { height: 6px; background: #edf0f4; border-radius: 3px; overflow: hidden; }
    .bar i { display: block; height: 100%; background: #3d8b6a; border-radius: 3px; }
    .bar i.mid { background: #d99a20; }
    .bar i.high { background: #c8443a; }
    .versions dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; margin: 2px 0 0; }
    .versions dt { color: var(--muted); font-size: 12.5px; }
    .versions dd { margin: 0; text-align: right; }
    .r { text-align: right; }
    .comp { margin-left: 6px; font-weight: 560; color: #3d4a61; }
    .kind { display: inline-block; width: 30px; font-size: 11px; font-weight: 650; color: var(--faint); letter-spacing: 0.03em; }
    .proj { margin-left: 6px; background: #fff6e0; color: #8a5a00; }
    .restarts { margin-left: 6px; font-size: 12px; color: var(--warn); font-weight: 560; }
    .notice a { margin-left: 4px; font-weight: 560; }
    .notice svg { flex: none; margin-top: 1px; color: var(--warn); }
  `,
})
export class HomePage implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly sys = signal<SystemInfo | null>(null);
  protected readonly apps = signal<AppGroup[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  private timer?: ReturnType<typeof setInterval>;

  protected readonly rows = computed<Row[]>(() =>
    this.apps().flatMap((a) =>
      a.envs.flatMap((e) =>
        e.units.map((u) => {
          const comp = /\/([a-z0-9]+)@/.exec(u.ref)?.[1];
          return { app: a.name, project: a.project, env: e.env, ...(comp ? { component: comp } : {}), unit: u, first: false };
        }),
      ),
    ).map((r, i, all) => ({ ...r, first: i === 0 || all[i - 1]!.app !== r.app })),
  );
  protected readonly problems = computed(() => this.rows().filter((r) => resultTone(r.unit.last_result) !== 'ok'));

  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly uptime = uptime;
  protected readonly rel = releaseParts;
  protected readonly stateTone = stateTone;
  protected readonly resultTone = resultTone;
  protected readonly resultText = RESULT_TEXT;

  ngOnInit(): void {
    void this.load();
    this.timer = setInterval(() => void this.load(), 30_000);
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
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  cpuPercent(s: SystemInfo): number {
    return Math.min(100, Math.round(((s.load[0] ?? 0) / Math.max(1, s.cpus)) * 100));
  }

  level(p: number): string {
    return p >= 90 ? 'high' : p >= 75 ? 'mid' : '';
  }

  open(r: Row): void {
    void this.router.navigate(['/apps', r.app], { queryParams: { env: r.env, unit: r.component } });
  }
}
