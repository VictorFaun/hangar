import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorText, unitPath } from '../api';
import { ago, duration, envOrder, KIND_TEXT, ORIGIN_TEXT, releaseParts, resultTone, RESULT_TEXT, stateTone, when } from '../format';
import type { AppGroup, EnvDetail } from '../types';
import { LogsView } from './logs';

type Tab = 'releases' | 'deploys' | 'logs' | 'config';

const TABS: { id: Tab; label: string }[] = [
  { id: 'releases', label: 'Releases' },
  { id: 'deploys', label: 'Deploys' },
  { id: 'logs', label: 'Logs' },
  { id: 'config', label: 'Configuración' },
];

const CONFIG_TEXT: Record<string, string> = {
  type: 'Tipo',
  domain: 'Dominio',
  branch: 'Rama',
  deploy: 'Deploy',
  protected: 'Protegido',
  node: 'Node',
  port: 'Puerto',
  instances: 'Instancias',
  memory_limit: 'Límite de memoria',
  healthcheck: 'Healthcheck',
  database: 'Base de datos',
  spa: 'SPA',
  nginx: 'Nginx',
  keep_releases: 'Releases guardadas',
};

@Component({
  selector: 'hangar-app-detail',
  imports: [RouterLink, LogsView],
  template: `
    <div class="page">
      <a routerLink="/" class="back">← Inicio</a>

      @if (group(); as g) {
        <div class="page-head head">
          <div>
            <h1>
              {{ g.name }}
              @if (g.project) {
                <span class="tag proj">proyecto</span>
              }
            </h1>
            @if (detail()?.status; as st) {
              <p class="meta">
                <span class="pill {{ stateTone(st.state) }}">{{ st.state }}</span>
                <a [href]="'https://' + st.domain" target="_blank" rel="noopener noreferrer">{{ st.domain }}</a>
                <span>{{ st.type === 'api' ? 'API' : 'Web estática' }}</span>
                @if (st.port) {
                  <span class="mono">:{{ st.port }}</span>
                }
                @if (st.cpu !== undefined) {
                  <span class="num">{{ st.cpu }}% CPU · {{ st.memory_mb }} MB · {{ st.restarts }} reinicios</span>
                }
              </p>
            }
          </div>
          <div class="pickers">
            <div class="segmented">
              @for (e of envs(); track e) {
                <a [routerLink]="[]" [queryParams]="{ env: e, unit: component() }" queryParamsHandling="merge" [class.active]="e === currentEnv()">{{ e }}</a>
              }
            </div>
            @if (components().length > 1) {
              <div class="segmented">
                @for (c of components(); track c) {
                  <a [routerLink]="[]" [queryParams]="{ unit: c }" queryParamsHandling="merge" [class.active]="c === component()">{{ c }}</a>
                }
              </div>
            }
          </div>
        </div>

        <nav class="tabs">
          @for (t of tabs; track t.id) {
            <a [routerLink]="[]" [queryParams]="{ tab: t.id }" queryParamsHandling="merge" [class.active]="t.id === currentTab()">{{ t.label }}</a>
          }
        </nav>

        @if (error()) {
          <div class="error-box">{{ error() }}</div>
        }

        @if (detail(); as d) {
          @switch (currentTab()) {
            @case ('releases') {
              <div class="card">
                <table class="grid">
                  <thead>
                    <tr>
                      <th>Release</th>
                      <th>Fecha</th>
                      <th>Commit</th>
                      <th>Rama</th>
                      <th>Origen</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (r of d.releases; track r.release) {
                      <tr>
                        <td class="mono">{{ r.release }}</td>
                        <td class="nowrap">{{ r.date }}</td>
                        <td class="mono">{{ r.commit ?? '—' }}</td>
                        <td>{{ r.branch ?? '—' }}</td>
                        <td>{{ r.promoted_from ? 'promovida desde ' + r.promoted_from : 'deploy' }}</td>
                        <td class="r">
                          @if (r.current) {
                            <span class="pill ok">activa</span>
                          }
                        </td>
                      </tr>
                    } @empty {
                      <tr><td colspan="6" class="empty">Este entorno todavía no tiene releases.</td></tr>
                    }
                  </tbody>
                </table>
              </div>
              <p class="faint hint">El servidor guarda las últimas releases para poder volver a una anterior sin pasar por CI.</p>
            }
            @case ('deploys') {
              <div class="card">
                <table class="grid">
                  <thead>
                    <tr>
                      <th>Cuándo</th>
                      <th>Tipo</th>
                      <th>Release</th>
                      <th>Rama</th>
                      <th>Por</th>
                      <th class="r">Duración</th>
                      <th>Resultado</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (x of d.deploys; track x.at) {
                      <tr [class.row-warn]="resultTone(x.result) === 'warn'" [class.row-bad]="resultTone(x.result) === 'bad'">
                        <td class="nowrap" [title]="when(x.at)">{{ ago(x.at) }}</td>
                        <td>{{ kindText[x.kind ?? 'deploy'] }}</td>
                        <td class="nowrap"><span class="mono">{{ rel(x.release).sha }}</span><span class="faint"> · {{ rel(x.release).date }}</span></td>
                        <td>{{ x.branch ?? '—' }}</td>
                        <td>
                          <span class="tag">{{ originText[x.origin] ?? x.origin }}</span>
                          <span class="muted"> {{ x.actor }}</span>
                        </td>
                        <td class="r num nowrap">{{ duration(x.duration_ms) }}</td>
                        <td>
                          <span class="pill {{ resultTone(x.result) }}">{{ resultText[x.result] ?? x.result }}</span>
                          @if (x.message) {
                            <div class="msg">{{ x.message }}</div>
                          }
                        </td>
                      </tr>
                    } @empty {
                      <tr><td colspan="7" class="empty">Sin deploys registrados.</td></tr>
                    }
                  </tbody>
                </table>
              </div>
            }
            @case ('logs') {
              <hangar-logs [path]="path()" />
            }
            @case ('config') {
              <div class="card config">
                <dl>
                  @for (e of configEntries(); track e.key) {
                    <dt>{{ configText[e.key] ?? e.key }}</dt>
                    <dd [class.mono]="e.mono">{{ e.value }}</dd>
                  }
                </dl>
              </div>
              <p class="faint hint">Sin secretos: las variables del <span class="mono">.env</span> se ven en la pestaña Variables (solo admin, etapa de administración).</p>
            }
          }
        } @else if (!error()) {
          <p class="loading">Cargando…</p>
        }
      } @else if (error()) {
        <div class="error-box">{{ error() }}</div>
      } @else {
        <p class="loading">Cargando…</p>
      }
    </div>
  `,
  styles: `
    .back { display: inline-block; margin-bottom: 10px; color: var(--muted); font-size: 13px; }
    .head { align-items: flex-start; margin-bottom: 0; }
    h1 { display: flex; align-items: center; gap: 10px; }
    .proj { background: #fff6e0; color: #8a5a00; font-size: 12px; }
    .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; margin-top: 8px !important; color: var(--muted); }
    .pickers { display: flex; gap: 10px; }
    .r { text-align: right; }
    .msg { font-size: 12.5px; color: #6b3a00; margin-top: 4px; }
    .row-bad .msg { color: var(--bad); }
    .hint { font-size: 12.5px; margin: 10px 2px 0; }
    .config dl { display: grid; grid-template-columns: 200px 1fr; margin: 0; }
    .config dt, .config dd { padding: 10px 16px; border-bottom: 1px solid var(--border); margin: 0; }
    .config dt { color: var(--muted); font-weight: 560; }
    .config dt:nth-last-child(2), .config dd:last-child { border-bottom: 0; }
  `,
})
export class AppDetailPage {
  private readonly api = inject(Api);
  readonly app = input.required<string>();
  readonly env = input<string>();
  readonly unit = input<string>();
  readonly tab = input<string>();

  protected readonly tabs = TABS;
  protected readonly group = signal<AppGroup | null>(null);
  protected readonly detail = signal<EnvDetail | null>(null);
  protected readonly error = signal('');

  protected readonly envs = computed(() => (this.group()?.envs ?? []).map((e) => e.env).sort((a, b) => envOrder(a) - envOrder(b)));
  protected readonly currentEnv = computed(() => {
    const e = this.env();
    return e && this.envs().includes(e) ? e : this.envs()[0];
  });
  protected readonly components = computed(() => {
    const units = this.group()?.envs.find((e) => e.env === this.currentEnv())?.units ?? [];
    return units.map((u) => /\/([a-z0-9]+)@/.exec(u.ref)?.[1]).filter((c): c is string => !!c);
  });
  protected readonly component = computed(() => {
    const c = this.unit();
    const all = this.components();
    return c && all.includes(c) ? c : all[0];
  });
  protected readonly currentTab = computed<Tab>(() => (TABS.some((t) => t.id === this.tab()) ? (this.tab() as Tab) : 'releases'));
  protected readonly path = computed(() => unitPath(this.app(), this.currentEnv() ?? 'prod', this.component()));
  protected readonly configEntries = computed(() =>
    Object.entries(this.detail()?.config ?? {})
      .filter(([k, v]) => k !== 'ref' && v !== undefined)
      .map(([key, v]) => {
        if (typeof v === 'boolean') return { key, value: v ? 'sí' : 'no', mono: false };
        if (v === null) return { key, value: '—', mono: false };
        if (typeof v === 'object') return { key, value: Object.entries(v as object).map(([a, b]) => `${a}: ${String(b)}`).join(' · '), mono: true };
        return { key, value: String(v), mono: typeof v === 'number' || key === 'healthcheck' || key === 'database' || key === 'memory_limit' };
      }),
  );

  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly duration = duration;
  protected readonly rel = releaseParts;
  protected readonly stateTone = stateTone;
  protected readonly resultTone = resultTone;
  protected readonly resultText = RESULT_TEXT;
  protected readonly kindText = KIND_TEXT;
  protected readonly originText = ORIGIN_TEXT;
  protected readonly configText = CONFIG_TEXT;

  constructor() {
    effect(() => {
      const app = this.app();
      untracked(() => {
        this.group.set(null);
        this.error.set('');
      });
      this.api.app(app).then(
        (g) => this.group.set(g),
        (e: unknown) => this.error.set(errorText(e)),
      );
    });
    effect(() => {
      const env = this.currentEnv();
      if (!env) return;
      const app = this.app();
      const comp = this.component();
      const key = untracked(() => this.path());
      untracked(() => this.detail.set(null));
      this.api.env(app, env, comp).then(
        (d) => {
          if (this.path() !== key) return; // llegó tarde: ya se eligió otro entorno
          this.detail.set(d);
          this.error.set('');
        },
        (e: unknown) => this.error.set(errorText(e)),
      );
    });
  }
}
