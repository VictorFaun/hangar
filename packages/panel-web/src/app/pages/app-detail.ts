import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, Session, unitPath } from '../api';
import { ago, duration, envOrder, KIND_TEXT, ORIGIN_TEXT, releaseParts, resultTone, RESULT_TEXT, stateTone, when } from '../format';
import type { AppGroup, EnvDetail, MigrateStatus } from '../types';
import { Dialogs } from '../ui/dialogs';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';
import { LogsView } from './logs';

type Tab = 'releases' | 'deploys' | 'migrations' | 'logs' | 'config';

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
  imports: [RouterLink, LogsView, Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        <div class="crumbs"><a routerLink="/">Inicio</a><hangar-icon name="chevron" [size]="12" /><span>{{ app() }}</span></div>
        <h1 class="title">
          {{ app() }}
          @if (group()?.project) {
            <span class="tag project">proyecto</span>
          }
          @if (isProtected()) {
            <span class="tag lock" title="Entorno protegido: las acciones delicadas piden confirmación extra"><hangar-icon name="lock" [size]="12" />protegido</span>
          }
        </h1>
      </div>
      @if (components().length > 1) {
        <div class="segmented" aria-label="Componente">
          @for (c of components(); track c) {
            <a [routerLink]="[]" [queryParams]="{ unit: c }" queryParamsHandling="merge" [class.active]="c === component()">{{ c }}</a>
          }
        </div>
      }
      <div class="segmented" aria-label="Entorno">
        @for (e of envs(); track e.env) {
          <a [routerLink]="[]" [queryParams]="{ env: e.env, unit: component() }" queryParamsHandling="merge" [class.active]="e.env === currentEnv()">
            <span class="dot {{ e.tone }}"></span>{{ e.env }}
          </a>
        }
      </div>
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      @if (detail(); as d) {
        <div class="facts">
          <div class="card fact">
            <span class="label">Estado</span>
            @if (d.status; as st) {
              <span class="fact-main"><span class="pill {{ stateTone(st.state) }}">{{ st.state }}</span></span>
              <a class="fact-sub link" [href]="'https://' + st.domain" target="_blank" rel="noopener noreferrer">{{ st.domain }} <hangar-icon name="external" [size]="12" /></a>
            }
          </div>
          <div class="card fact">
            <span class="label">Release activa</span>
            <span class="fact-main mono">{{ rel(d.status?.release).sha || '—' }}</span>
            <span class="fact-sub">{{ rel(d.status?.release).date }} @if (activeRelease()?.branch) {· {{ activeRelease()!.branch }}}</span>
          </div>
          <div class="card fact">
            <span class="label">Último deploy</span>
            <span class="fact-main">{{ ago(d.status?.last_deploy) }}</span>
            <span class="fact-sub"><span class="pill plain {{ resultTone(d.status?.last_result) }}">{{ resultText[d.status?.last_result ?? 'ok'] }}</span></span>
          </div>
          <div class="card fact">
            <span class="label">{{ d.status?.type === 'api' ? 'Proceso' : 'Tipo' }}</span>
            @if (d.status?.cpu !== undefined) {
              <span class="fact-main num">{{ d.status!.cpu }}% <small>CPU</small> · {{ d.status!.memory_mb }} <small>MB</small></span>
              <span class="fact-sub">puerto {{ d.status!.port }} · {{ d.status!.restarts }} reinicios</span>
            } @else if (d.status?.type === 'api') {
              <span class="fact-main faint">detenido</span>
              <span class="fact-sub">puerto {{ d.status!.port }}</span>
            } @else {
              <span class="fact-main">Web estática</span>
              <span class="fact-sub">Nginx sirve los archivos</span>
            }
          </div>
        </div>

        @if (session.can('operador')) {
          <div class="actions card">
            <span class="label act-label">Acciones</span>
            @if (isApi()) {
              <button (click)="restart()" [disabled]="!!busy() || !isOnline()">
                @if (busy() === 'restart') {<span class="spinner"></span>} @else {<hangar-icon name="restart" />}
                Reiniciar
              </button>
            }
            @if (isPaused()) {
              <button (click)="resume()" [disabled]="!!busy()">
                @if (busy() === 'resume') {<span class="spinner"></span>} @else {<hangar-icon name="play" />}
                Reanudar
              </button>
            } @else {
              <button (click)="pause()" [disabled]="!!busy()">
                @if (busy() === 'pause') {<span class="spinner"></span>} @else {<hangar-icon name="pause" />}
                Pausar
              </button>
            }
            @if (isApi()) {
              <button (click)="migrate()" [disabled]="!!busy() || !pendingCount()">
                @if (busy() === 'migrate') {<span class="spinner"></span>} @else {<hangar-icon name="layers" />}
                Migrar
                @if (pendingCount()) {
                  <span class="count">{{ pendingCount() }}</span>
                }
              </button>
              <button (click)="backup()" [disabled]="!!busy()">
                @if (busy() === 'backup') {<span class="spinner"></span>} @else {<hangar-icon name="save" />}
                Backup ahora
              </button>
            }
            <span class="spacer"></span>
            @if (promoteTargets().length) {
              <div class="menu-wrap">
                <button (click)="menuOpen.set(!menuOpen())" [disabled]="!!busy()" aria-haspopup="menu" [attr.aria-expanded]="menuOpen()">
                  @if (busy() === 'promote') {<span class="spinner"></span>} @else {<hangar-icon name="arrowUp" />}
                  Promover a…
                </button>
                @if (menuOpen()) {
                  <div class="menu card" role="menu">
                    <span class="menu-title">La release de {{ currentEnv() }} pasa a:</span>
                    @for (t of promoteTargets(); track t) {
                      <button class="ghost" role="menuitem" (click)="promote(t)"><span class="tag env-{{ t }}">{{ t }}</span>@if (t === 'prod') {<span class="faint lockinfo"><hangar-icon name="lock" [size]="12" /> pide TOTP</span>}</button>
                    }
                  </div>
                }
              </div>
            }
            @if (isApi() && !isProtected()) {
              <button class="danger-ghost" (click)="reset()" [disabled]="!!busy()">
                @if (busy() === 'reset') {<span class="spinner"></span>} @else {<hangar-icon name="wipe" />}
                Reiniciar base
              </button>
            }
          </div>
        } @else {
          <div class="readonly"><hangar-icon name="shield" [size]="14" /> Solo lectura: tu rol es lector.</div>
        }

        <nav class="tabs">
          @for (t of tabs(); track t.id) {
            <a [routerLink]="[]" [queryParams]="{ tab: t.id }" queryParamsHandling="merge" [class.active]="t.id === currentTab()">
              {{ t.label }}
              @if (t.count) {
                <span class="count">{{ t.count }}</span>
              }
            </a>
          }
        </nav>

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
                    <th class="r"></th>
                  </tr>
                </thead>
                <tbody>
                  @for (r of d.releases; track r.release) {
                    <tr [class.current]="r.current">
                      <td class="mono">{{ r.release }}</td>
                      <td class="nowrap">{{ r.date }}</td>
                      <td class="mono">{{ r.commit ?? '—' }}</td>
                      <td>{{ r.branch ?? '—' }}</td>
                      <td class="muted">{{ r.promoted_from ? 'promovida desde ' + r.promoted_from : 'deploy' }}</td>
                      <td class="r">
                        @if (r.current) {
                          <span class="pill ok">activa</span>
                        } @else if (session.can('operador')) {
                          <button class="sm" (click)="rollback(r.release)" [disabled]="!!busy()">
                            @if (busy() === 'rollback:' + r.release) {<span class="spinner"></span>} @else {<hangar-icon name="undo" [size]="14" />}
                            Volver a esta
                          </button>
                        }
                      </td>
                    </tr>
                  } @empty {
                    <tr><td colspan="6" class="empty">Este entorno todavía no tiene releases.</td></tr>
                  }
                </tbody>
              </table>
            </div>
            <p class="hint">El servidor guarda las últimas releases para volver a una anterior sin pasar por CI. Los deploys nuevos entran solo por CI.</p>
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
                  @for (x of d.deploys; track x.at + x.release) {
                    <tr [class.row-warn]="resultTone(x.result) === 'warn'" [class.row-bad]="resultTone(x.result) === 'bad'">
                      <td class="nowrap" [title]="when(x.at)">{{ ago(x.at) }}</td>
                      <td class="nowrap"><hangar-icon [name]="kindIcon(x.kind)" [size]="14" class="faint" /> {{ kindText[x.kind ?? 'deploy'] }}</td>
                      <td class="nowrap"><span class="mono">{{ rel(x.release).sha }}</span><span class="faint"> {{ rel(x.release).date }}</span></td>
                      <td>{{ x.branch ?? '—' }}</td>
                      <td class="nowrap"><span class="tag">{{ originText[x.origin] ?? x.origin }}</span><span class="muted"> {{ x.actor }}</span></td>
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
          @case ('migrations') {
            @if (migs(); as m) {
              <div class="migs">
                <div class="card">
                  <div class="card-head"><h2>Pendientes</h2><span class="hint">release {{ rel(m.release).sha }} · {{ m.tool }}</span></div>
                  @for (p of m.pending; track p) {
                    <div class="mig pending"><span class="dot warn"></span><span class="mono">{{ p }}</span></div>
                  } @empty {
                    <div class="empty small">{{ m.unknown ? (m.output ?? 'La herramienta no informa su estado.') : 'Sin migraciones pendientes.' }}</div>
                  }
                </div>
                <div class="card">
                  <div class="card-head"><h2>Aplicadas</h2><span class="hint">{{ m.applied.length }}</span></div>
                  @for (a of m.applied.slice().reverse(); track a.name) {
                    <div class="mig"><hangar-icon name="check" [size]="14" class="ok-ic" /><span class="mono">{{ a.name }}</span><span class="faint">{{ when(a.applied_at) }}</span></div>
                  } @empty {
                    <div class="empty small">Ninguna todavía.</div>
                  }
                </div>
              </div>
              <p class="hint">Migrar toma antes un snapshot de la base (queda en Backups) y aplica lo pendiente de la release activa.</p>
            } @else {
              <p class="loading"><span class="spinner"></span> Cargando migraciones…</p>
            }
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
            <p class="hint">Sin secretos: los valores del <span class="mono">.env</span> nunca se muestran.</p>
          }
        }
      } @else if (!error()) {
        <div class="facts">
          @for (i of [1, 2, 3, 4]; track i) {
            <div class="card fact"><div class="skeleton" style="height: 56px"></div></div>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .title { display: flex; align-items: center; gap: 10px; }
    .title .tag { font-size: 11.5px; }
    .facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
    .fact { padding: 13px 16px; display: grid; gap: 5px; align-content: start; }
    .fact-main { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
    .fact-main.mono { font-size: 16px; }
    .fact-main small { font-size: 12px; color: var(--muted); font-weight: 520; }
    .fact-sub { font-size: 12.5px; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; }
    .link { color: var(--link); }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; margin-top: 14px; }
    .act-label { margin: 0 6px 0 4px; }
    .spacer { flex: 1; }
    .count { font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--warn-dot); color: #fff; font-weight: 650; }
    .tabs .count { background: var(--warn-bg); color: var(--warn); }
    .readonly { margin-top: 14px; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12.5px; }
    .menu-wrap { position: relative; }
    .menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 10; min-width: 220px; padding: 6px; display: grid; gap: 2px; box-shadow: var(--shadow-lg); }
    .menu-title { font-size: 12px; color: var(--muted); padding: 6px 8px; }
    .menu button { justify-content: space-between; }
    .lockinfo { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; }
    tr.current td { background: color-mix(in srgb, var(--ok-bg) 45%, transparent); }
    .msg { font-size: 12.5px; color: var(--warn); margin-top: 4px; }
    .row-bad .msg { color: var(--bad); }
    .hint { font-size: 12.5px; color: var(--muted); margin: 10px 2px 0; }
    .migs { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .mig { display: flex; align-items: center; gap: 10px; padding: 9px 16px; border-bottom: 1px solid var(--border); }
    .mig:last-child { border-bottom: 0; }
    .mig .faint { margin-left: auto; font-size: 12px; }
    .mig.pending { background: color-mix(in srgb, var(--warn-bg) 50%, transparent); }
    .ok-ic { color: var(--ok); }
    .empty.small { padding: 20px; }
    .config dl { display: grid; grid-template-columns: 220px 1fr; margin: 0; }
    .config dt, .config dd { padding: 10px 16px; border-bottom: 1px solid var(--border); margin: 0; }
    .config dt { color: var(--muted); font-weight: 560; }
    .config dt:nth-last-child(2), .config dd:last-child { border-bottom: 0; }
    @media (max-width: 1100px) { .facts { grid-template-columns: 1fr 1fr; } }
  `,
})
export class AppDetailPage {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  protected readonly session = inject(Session);
  readonly app = input.required<string>();
  readonly env = input<string>();
  readonly unit = input<string>();
  readonly tab = input<string>();

  protected readonly group = signal<AppGroup | null>(null);
  protected readonly detail = signal<EnvDetail | null>(null);
  protected readonly migs = signal<MigrateStatus | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal<string | null>(null);
  protected readonly menuOpen = signal(false);
  private readonly reloadKey = signal(0);

  protected readonly envs = computed(() =>
    (this.group()?.envs ?? [])
      .map((e) => {
        const bad = e.units.some((u) => resultTone(u.last_result) !== 'ok');
        const paused = e.units.every((u) => stateTone(u.state) === 'idle');
        return { env: e.env, tone: bad ? 'warn' : paused ? '' : 'ok' };
      })
      .sort((a, b) => envOrder(a.env) - envOrder(b.env)),
  );
  protected readonly currentEnv = computed(() => {
    const e = this.env();
    const all = this.envs().map((x) => x.env);
    return e && all.includes(e) ? e : all[0];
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
  protected readonly path = computed(() => unitPath(this.app(), this.currentEnv() ?? 'prod', this.component()));
  protected readonly isApi = computed(() => this.detail()?.status?.type === 'api');
  protected readonly isProtected = computed(() => this.detail()?.config['protected'] === true);
  protected readonly isPaused = computed(() => stateTone(this.detail()?.status?.state ?? '') === 'idle');
  protected readonly isOnline = computed(() => stateTone(this.detail()?.status?.state ?? '') === 'ok');
  protected readonly activeRelease = computed(() => this.detail()?.releases.find((r) => r.current));
  protected readonly pendingCount = computed(() => this.migs()?.pending.length ?? 0);
  protected readonly promoteTargets = computed(() => this.envs().map((e) => e.env).filter((e) => e !== this.currentEnv()));
  protected readonly tabs = computed(() => [
    { id: 'releases' as Tab, label: 'Releases', count: 0 },
    { id: 'deploys' as Tab, label: 'Deploys', count: 0 },
    ...(this.isApi() ? [{ id: 'migrations' as Tab, label: 'Migraciones', count: this.pendingCount() }] : []),
    { id: 'logs' as Tab, label: 'Logs', count: 0 },
    { id: 'config' as Tab, label: 'Configuración', count: 0 },
  ]);
  protected readonly currentTab = computed<Tab>(() => {
    const t = this.tab();
    return this.tabs().some((x) => x.id === t) ? (t as Tab) : 'releases';
  });
  protected readonly configEntries = computed(() =>
    Object.entries(this.detail()?.config ?? {})
      .filter(([k, v]) => k !== 'ref' && v !== undefined)
      .map(([key, v]) => {
        if (typeof v === 'boolean') return { key, value: v ? 'sí' : 'no', mono: false };
        if (v === null) return { key, value: '—', mono: false };
        if (typeof v === 'object') return { key, value: Object.entries(v as object).map(([a, b]) => `${a}: ${String(b)}`).join(' · '), mono: true };
        return { key, value: String(v), mono: typeof v === 'number' || ['healthcheck', 'database', 'memory_limit'].includes(key) };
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
      this.reloadKey();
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
      const silent = untracked(() => this.detail()?.ref.startsWith(app));
      this.reloadKey();
      const key = untracked(() => this.path());
      if (!silent) untracked(() => this.detail.set(null));
      untracked(() => this.menuOpen.set(false));
      this.api.env(app, env, comp).then(
        (d) => {
          if (this.path() !== key) return; // llegó tarde: ya se eligió otro entorno
          this.detail.set(d);
          this.error.set('');
          if (d.status?.type === 'api') this.api.migrations(app, env, comp).then((m) => this.path() === key && this.migs.set(m), () => this.migs.set(null));
          else this.migs.set(null);
        },
        (e: unknown) => this.error.set(errorText(e)),
      );
    });
  }

  private ref(): string {
    return this.detail()?.ref ?? '';
  }

  private url(verb: string): string {
    return `/api/apps/${this.path()}/${verb}`;
  }

  kindIcon(kind: string | undefined): string {
    return kind === 'rollback' ? 'undo' : kind === 'promote' ? 'arrowUp' : 'rocket';
  }

  /** Ejecuta una acción: confirma, llama a la API, avisa y recarga. */
  private async run(key: string, confirmed: Promise<boolean>, url: string, body: object, okText: string, reason?: string): Promise<boolean> {
    if (!(await confirmed)) return false;
    this.busy.set(key);
    try {
      const r = await this.api.act(url, body, reason);
      if (r === undefined) return false;
      this.toasts.show('ok', okText, this.ref());
      this.reloadKey.update((n) => n + 1);
      return true;
    } catch (e) {
      this.toasts.show('bad', 'No se pudo completar', errorText(e));
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  restart(): void {
    void this.run(
      'restart',
      this.dialogs.confirm({ title: `Reiniciar ${this.ref()}`, body: 'PM2 recarga el proceso con sus variables actuales. Con más de una instancia no se corta el servicio.', detail: `hangar restart ${this.ref()}`, confirmText: 'Reiniciar', icon: 'restart' }),
      this.url('restart'),
      {},
      'Proceso reiniciado',
    );
  }

  pause(): void {
    void this.run(
      'pause',
      this.dialogs.confirm({
        title: `Pausar ${this.ref()}`,
        body: 'Detiene el entorno y Nginx muestra la página de mantenimiento hasta que lo reanudes.',
        detail: `hangar pause ${this.ref()}`,
        confirmText: 'Pausar',
        danger: true,
        icon: 'pause',
        ...(this.isProtected() ? { typeToConfirm: this.app() } : {}),
      }),
      this.url('pause'),
      {},
      'Entorno en pausa',
    );
  }

  resume(): void {
    void this.run(
      'resume',
      this.dialogs.confirm({ title: `Reanudar ${this.ref()}`, body: 'Vuelve a levantar el entorno y Nginx deja de mostrar la página de mantenimiento.', detail: `hangar resume ${this.ref()}`, confirmText: 'Reanudar', icon: 'play' }),
      this.url('resume'),
      {},
      'Entorno reanudado',
    );
  }

  migrate(): void {
    const n = this.pendingCount();
    void this.run(
      'migrate',
      this.dialogs.confirm({
        title: `Aplicar ${n} ${n === 1 ? 'migración' : 'migraciones'}`,
        body: `Antes se toma un snapshot de la base de ${this.ref()}. Si una migración falla, la release activa no cambia.`,
        detail: `hangar migrate ${this.ref()}`,
        confirmText: 'Migrar',
        icon: 'layers',
        ...(this.isProtected() ? { typeToConfirm: this.app() } : {}),
      }),
      this.url('migrate'),
      {},
      'Migraciones aplicadas',
    );
  }

  backup(): void {
    void this.run(
      'backup',
      this.dialogs.confirm({ title: `Backup de ${this.ref()}`, body: 'Hace un dump de la base ahora. Queda en Backups, como snapshot.', detail: `hangar db backup ${this.ref()}`, confirmText: 'Hacer backup', icon: 'save' }),
      `/api/backups/${this.path()}/run`,
      {},
      'Backup listo',
    );
  }

  reset(): void {
    void this.run(
      'reset',
      this.dialogs.confirm({
        title: `Reiniciar la base de ${this.ref()}`,
        body: 'Vacía la base, aplica las migraciones y carga los datos de ejemplo. Los datos actuales se pierden.',
        detail: `hangar db reset ${this.ref()}`,
        confirmText: 'Reiniciar base',
        danger: true,
        typeToConfirm: this.app(),
      }),
      this.url('db/reset'),
      {},
      'Base reiniciada con datos de ejemplo',
    );
  }

  rollback(release: string): void {
    const p = releaseParts(release);
    void this.run(
      `rollback:${release}`,
      this.dialogs.confirm({
        title: `Volver a ${p.sha}`,
        body: `Activa en ${this.ref()} la release del ${p.date}, que ya está en el servidor. No pasa por CI ni recompila.`,
        detail: `hangar rollback ${this.ref()} ${release}`,
        confirmText: 'Volver a esta',
        icon: 'undo',
        ...(this.isProtected() ? { typeToConfirm: this.app() } : {}),
      }),
      this.url('rollback'),
      { release },
      `Release ${p.sha} activa`,
    );
  }

  promote(to: string): void {
    this.menuOpen.set(false);
    const from = this.currentEnv()!;
    const comp = this.component();
    const target = `${this.app()}${comp ? `/${comp}` : ''}`;
    void this.run(
      'promote',
      this.dialogs.confirm({
        title: `Promover de ${from} a ${to}`,
        body: `Activa en ${to} exactamente la release que corre en ${from} (${releaseParts(this.detail()?.status?.release).sha}), sin recompilar.${to === 'prod' ? ' Te pedirá tu código TOTP.' : ''}`,
        detail: `hangar promote ${target} --from ${from} --to ${to}`,
        confirmText: 'Promover',
        icon: 'arrowUp',
      }),
      `/api/apps/${encodeURIComponent(this.app())}/promote`,
      { from, to, ...(comp ? { component: comp } : {}) },
      `Promovido a ${to}`,
      `Promover a ${to}, un entorno protegido, necesita tu código TOTP.`,
    ).then((ok) => {
      if (ok) void this.router.navigate([], { queryParams: { env: to }, queryParamsHandling: 'merge' });
    });
  }
}
