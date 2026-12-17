import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, Session, unitPath } from '../api';
import { ago, duration, envOrder, KIND_TEXT, ORIGIN_TEXT, releaseParts, resultTone, RESULT_TEXT, stateTone, when } from '../format';
import type { AppGroup, EnvDetail, MigrateStatus } from '../types';
import { Dialogs } from '../ui/dialogs';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';
import { Viewport } from '../ui/viewport';
import { DatabasePanel } from './detail/database';
import { EnvironmentsPanel } from './detail/environments';
import { RegistryEditor } from './detail/registry';
import { VarsPanel } from './detail/vars';
import { LogsView } from './logs';

type Tab = 'resumen' | 'releases' | 'deploys' | 'migrations' | 'logs' | 'vars' | 'database' | 'config' | 'environments';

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
  imports: [RouterLink, NgTemplateOutlet, LogsView, Icon, VarsPanel, DatabasePanel, RegistryEditor, EnvironmentsPanel],
  template: `
    <header class="topbar">
      <div class="titles">
        <div class="crumbs"><a routerLink="/apps">Apps</a><hangar-icon name="chevron" [size]="12" /><span>{{ app() }}</span></div>
      </div>
    </header>

    <div class="page">
      <section class="card hero">
        <span class="thumb lg {{ group()?.project ? 'project' : isApi() ? 'api' : 'static' }}">{{ app().slice(0, 1).toUpperCase() }}</span>
        <div class="hero-text">
          <h1 class="title">
            {{ app() }}
            @if (group()?.project) {
              <span class="tag project">proyecto</span>
            }
            @if (isProtected()) {
              <span class="tag lock" title="Entorno protegido: las acciones delicadas piden confirmación extra"><hangar-icon name="lock" [size]="12" />protegido</span>
            }
          </h1>
          @if (detail()?.status; as st) {
            <div class="hero-sub">
              <span class="pill {{ stateTone(st.state) }}">{{ st.state }}</span>
              <a [href]="'https://' + st.domain" target="_blank" rel="noopener noreferrer">{{ st.domain }} <hangar-icon name="external" [size]="12" /></a>
              <span class="faint">· {{ isApi() ? 'API Node' : 'Web estática' }}</span>
            </div>
          }
        </div>
        <div class="selectors">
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
        </div>
      </section>

      @if (error()) {
        <div class="error-box gap">{{ error() }}</div>
      }

      <div class="layout">
        <nav class="subnav card" aria-label="Secciones">
          @for (t of tabs(); track t.id) {
            @if (t.group) {
              <span class="sub-group">{{ t.group }}</span>
            }
            <a [routerLink]="[]" [queryParams]="{ tab: t.id }" queryParamsHandling="merge" [class.active]="t.id === currentTab()">
              <hangar-icon [name]="t.icon" [size]="18" />
              <span>{{ t.label }}</span>
              @if (t.count) {
                <span class="count">{{ t.count }}</span>
              }
            </a>
          }
        </nav>

        <section class="content">
          @if (detail(); as d) {
            @switch (currentTab()) {
              @case ('resumen') {
                <div class="facts">
                  <div class="card fact">
                    <span class="label">Release activa</span>
                    <span class="fact-main mono">{{ rel(d.status?.release).sha || '—' }}</span>
                    <span class="fact-sub">{{ rel(d.status?.release).date }} @if (activeRelease()?.branch) {· {{ activeRelease()!.branch }}}</span>
                  </div>
                  <div class="card fact">
                    <span class="label">Último deploy</span>
                    <span class="fact-main">{{ d.status?.last_deploy ? ago(d.status?.last_deploy) : '—' }}</span>
                    @if (d.status?.last_result) {
                      <span class="fact-sub"><span class="pill plain {{ resultTone(d.status?.last_result) }}">{{ resultText[d.status!.last_result!] }}</span></span>
                    }
                  </div>
                  <div class="card fact">
                    <span class="label">{{ isApi() ? 'Proceso' : 'Tipo' }}</span>
                    @if (d.status?.cpu !== undefined) {
                      <span class="fact-main num">{{ d.status!.cpu }}% <small>CPU</small> · {{ d.status!.memory_mb }} <small>MB</small></span>
                      <span class="fact-sub">puerto {{ d.status!.port }} · {{ d.status!.restarts }} reinicios</span>
                    } @else if (isApi()) {
                      <span class="fact-main faint">detenido</span>
                      <span class="fact-sub">puerto {{ d.status!.port }}</span>
                    } @else {
                      <span class="fact-main">Web estática</span>
                      <span class="fact-sub">Nginx sirve los archivos</span>
                    }
                  </div>
                  <div class="card fact">
                    <span class="label">Deploy</span>
                    <span class="fact-main">{{ d.config['branch'] ? 'automático' : 'manual' }}</span>
                    <span class="fact-sub">@if (d.config['branch']) {<hangar-icon name="branch" [size]="13" /> {{ d.config['branch'] }}} @else {sin rama}</span>
                  </div>
                </div>

                @if (session.can('operador')) {
                  <div class="card actions">
                    <div class="card-head"><h2>Acciones rápidas</h2><span class="hint">Cada una muestra el comando de hangar antes de correrlo</span></div>
                    <div class="act-grid">
                      @if (isApi()) {
                        <button class="act" (click)="restart()" [disabled]="!!busy() || !isOnline()">
                          <span class="act-ic">@if (busy() === 'restart') {<span class="spinner"></span>} @else {<hangar-icon name="restart" [size]="20" />}</span>
                          <span class="act-t">Reiniciar</span><span class="act-d">Recarga el proceso</span>
                        </button>
                      }
                      @if (isPaused()) {
                        <button class="act" (click)="resume()" [disabled]="!!busy()">
                          <span class="act-ic">@if (busy() === 'resume') {<span class="spinner"></span>} @else {<hangar-icon name="play" [size]="20" />}</span>
                          <span class="act-t">Reanudar</span><span class="act-d">Vuelve a levantarlo</span>
                        </button>
                      } @else {
                        <button class="act" (click)="pause()" [disabled]="!!busy()">
                          <span class="act-ic">@if (busy() === 'pause') {<span class="spinner"></span>} @else {<hangar-icon name="pause" [size]="20" />}</span>
                          <span class="act-t">Pausar</span><span class="act-d">Página de mantenimiento</span>
                        </button>
                      }
                      @if (isApi()) {
                        <button class="act" (click)="migrate()" [disabled]="!!busy() || !pendingCount()">
                          <span class="act-ic">@if (busy() === 'migrate') {<span class="spinner"></span>} @else {<hangar-icon name="layers" [size]="20" />}</span>
                          <span class="act-t">Migrar @if (pendingCount()) {<span class="count">{{ pendingCount() }}</span>}</span><span class="act-d">{{ pendingCount() ? 'Hay pendientes' : 'Al día' }}</span>
                        </button>
                        <button class="act" (click)="backup()" [disabled]="!!busy()">
                          <span class="act-ic">@if (busy() === 'backup') {<span class="spinner"></span>} @else {<hangar-icon name="save" [size]="20" />}</span>
                          <span class="act-t">Backup ahora</span><span class="act-d">Dump de la base</span>
                        </button>
                      }
                      @if (promoteTargets().length) {
                        <div class="menu-wrap">
                          <button class="act" (click)="menuOpen.set(!menuOpen())" [disabled]="!!busy()" aria-haspopup="menu" [attr.aria-expanded]="menuOpen()">
                            <span class="act-ic">@if (busy() === 'promote') {<span class="spinner"></span>} @else {<hangar-icon name="arrowUp" [size]="20" />}</span>
                            <span class="act-t">Promover a…</span><span class="act-d">Sin recompilar</span>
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
                        <button class="act act-danger" (click)="reset()" [disabled]="!!busy()">
                          <span class="act-ic">@if (busy() === 'reset') {<span class="spinner"></span>} @else {<hangar-icon name="wipe" [size]="20" />}</span>
                          <span class="act-t">Reiniciar base</span><span class="act-d">Datos de ejemplo</span>
                        </button>
                      }
                    </div>
                  </div>
                } @else {
                  <div class="readonly"><hangar-icon name="shield" [size]="14" /> Solo lectura: tu rol es lector.</div>
                }

                <div class="card section">
                  <div class="card-head"><h2>Deploys recientes</h2><a [routerLink]="[]" [queryParams]="{ tab: 'deploys' }" queryParamsHandling="merge">Ver todos</a></div>
                  <ng-container *ngTemplateOutlet="deploysTable; context: { list: d.deploys.slice(0, 5) }" />
                </div>
              }
              @case ('releases') {
                <div class="card">
                  <div class="card-head"><h2>Releases en el servidor</h2><span class="hint">Volver a una anterior no pasa por CI ni recompila</span></div>
                  <table class="grid">
                    <thead>
                      <tr><th>Release</th><th>Fecha</th><th>Commit</th><th>Rama</th><th>Origen</th><th class="r"></th></tr>
                    </thead>
                    <tbody>
                      @for (r of d.releases; track r.release) {
                        <tr [class.current]="r.current">
                          <td class="mono">{{ r.release }}</td>
                          <td class="nowrap">{{ r.date }}</td>
                          <td class="mono desk">{{ r.commit ?? '—' }}</td>
                          <td class="desk">{{ r.branch ?? '—' }}</td>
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
                        <tr><td colspan="6" class="empty">Este entorno todavía no tiene releases: el primer deploy llega por CI.</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
              @case ('deploys') {
                <div class="card">
                  <div class="card-head"><h2>Historial de deploys</h2><span class="hint">Los deploys nuevos entran solo por CI</span></div>
                  <ng-container *ngTemplateOutlet="deploysTable; context: { list: d.deploys }" />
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
                      @if (m.pending.length && session.can('operador')) {
                        <div class="mig-act"><button class="primary" (click)="migrate()" [disabled]="!!busy()">@if (busy() === 'migrate') {<span class="spinner"></span>} @else {<hangar-icon name="layers" />} Aplicar {{ m.pending.length }}</button></div>
                      }
                    </div>
                    <div class="card">
                      <div class="card-head"><h2>Aplicadas</h2><span class="hint">{{ m.applied.length }}</span></div>
                      @for (x of m.applied.slice().reverse(); track x.name) {
                        <div class="mig"><hangar-icon name="check" [size]="14" class="ok-ic" /><span class="mono">{{ x.name }}</span><span class="faint">{{ when(x.applied_at) }}</span></div>
                      } @empty {
                        <div class="empty small">Ninguna todavía.</div>
                      }
                    </div>
                  </div>
                  <p class="hint">Migrar toma antes un snapshot de la base (queda en Base de datos) y aplica lo pendiente de la release activa.</p>
                } @else {
                  <p class="loading"><span class="spinner"></span> Cargando migraciones…</p>
                }
              }
              @case ('logs') {
                <hangar-logs [path]="path()" />
              }
              @case ('vars') {
                <hangar-vars [app]="app()" [env]="currentEnv()!" [component]="component()" [ref]="d.ref" />
              }
              @case ('database') {
                <hangar-database [app]="app()" [env]="currentEnv()!" [component]="component()" [ref]="d.ref" [isProtected]="isProtected()" [envs]="envNames()" [highlight]="snapshot()" (changed)="reload()" />
              }
              @case ('config') {
                <div class="card config">
                  <div class="card-head"><h2>Configuración de {{ d.ref }}</h2><span class="hint">Lo que resolvió hangar a partir del registro</span></div>
                  <dl>
                    @for (e of configEntries(); track e.key) {
                      <dt>{{ configText[e.key] ?? e.key }}</dt>
                      <dd [class.mono]="e.mono">{{ e.value }}</dd>
                    }
                  </dl>
                </div>
                @if (session.can('admin') && viewport.mobile()) {
                  <div class="section desk-only"><hangar-icon name="monitor" [size]="18" /><span><strong>Editar el registro</strong> se hace desde un computador: en una pantalla chica es fácil equivocarse con el YAML.</span></div>
                } @else if (session.can('admin')) {
                  <div class="section"><hangar-registry [app]="app()" (saved)="reload()" /></div>
                } @else {
                  <p class="hint">Sin secretos: los valores del <span class="mono">.env</span> nunca se muestran.</p>
                }
              }
              @case ('environments') {
                <hangar-environments [app]="app()" [envs]="envInfo()" (changed)="envChanged($event)" />
              }
            }
          } @else if (!error()) {
            <div class="facts">
              @for (i of [1, 2, 3, 4]; track i) {
                <div class="card fact"><div class="skeleton" style="height: 56px"></div></div>
              }
            </div>
          }
        </section>
      </div>
    </div>

    <ng-template #deploysTable let-list="list">
      <table class="grid">
        <thead>
          <tr><th>Cuándo</th><th>Tipo</th><th>Release</th><th>Rama</th><th>Por</th><th class="r">Duración</th><th>Resultado</th></tr>
        </thead>
        <tbody>
          @for (x of list; track x.at + x.release) {
            <tr [class.row-warn]="resultTone(x.result) === 'warn'" [class.row-bad]="resultTone(x.result) === 'bad'">
              <td class="nowrap" [title]="when(x.at)">{{ ago(x.at) }}</td>
              <td class="nowrap"><hangar-icon [name]="kindIcon(x.kind)" [size]="14" class="faint" /> {{ kindText[x.kind ?? 'deploy'] }}</td>
              <td class="nowrap"><span class="mono">{{ rel(x.release).sha }}</span><span class="faint"> {{ rel(x.release).date }}</span></td>
              <td class="desk">{{ x.branch ?? '—' }}</td>
              <td class="nowrap"><span class="tag">{{ originText[x.origin] ?? x.origin }}</span><span class="muted"> {{ x.actor }}</span></td>
              <td class="r num nowrap desk">{{ duration(x.duration_ms) }}</td>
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
    </ng-template>
  `,
  styles: `
    .hero { display: flex; align-items: center; gap: 18px; padding: 20px 22px; }
    .hero-text { display: grid; gap: 6px; min-width: 0; }
    .title { display: flex; align-items: center; gap: 10px; }
    .title .tag { font-size: 11.5px; }
    .hero-sub { display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
    .hero-sub a { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; }
    .selectors { margin-left: auto; display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; }
    .gap { margin-top: 16px; }
    .layout { display: grid; grid-template-columns: 232px minmax(0, 1fr); gap: 20px; margin-top: 20px; align-items: start; }
    .subnav { padding: 10px; display: grid; gap: 2px; position: sticky; top: 84px; }
    .sub-group { font-size: 11.5px; font-weight: 700; color: var(--faint); text-transform: uppercase; letter-spacing: 0.06em; padding: 12px 12px 4px; }
    .subnav a { display: flex; align-items: center; gap: 12px; padding: 9px 12px; border-radius: 9px; color: var(--text-2); font-weight: 600; text-decoration: none; }
    .subnav a hangar-icon { color: var(--muted); }
    .subnav a:hover { background: var(--surface-hover); }
    .subnav a.active { background: var(--primary-soft); color: var(--accent-ink); }
    .subnav a.active hangar-icon { color: var(--accent-ink); }
    .subnav .count { margin-left: auto; }
    .content { min-width: 0; }
    .facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
    .fact { padding: 16px 18px; display: grid; gap: 6px; align-content: start; }
    .fact-main { font-size: 19px; font-weight: 720; letter-spacing: -0.01em; }
    .fact-main.mono { font-size: 17px; }
    .fact-main small { font-size: 12px; color: var(--muted); font-weight: 520; }
    .fact-sub { font-size: 12.5px; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; }
    .actions { margin-top: 16px; }
    .act-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; padding: 16px 20px 20px; }
    .act { display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: 12px; row-gap: 1px; align-items: center; justify-content: stretch; text-align: left; padding: 12px 14px; border-radius: 12px; height: 100%; width: 100%; white-space: normal; }
    .act:hover:not(:disabled) { border-color: var(--primary); background: var(--surface); box-shadow: var(--shadow-md); }
    .act-ic { grid-row: 1 / 3; width: 40px; height: 40px; border-radius: 10px; display: grid; place-items: center; background: var(--primary-soft); color: var(--accent-ink); }
    .act-t { font-weight: 680; display: inline-flex; align-items: center; gap: 6px; }
    .act-d { font-size: 12px; color: var(--muted); font-weight: 500; }
    .act.act-danger .act-ic { background: var(--bad-bg); color: var(--bad); }
    .act.act-danger .act-t { color: var(--bad); }
    .act.act-danger:hover:not(:disabled) { border-color: var(--bad-dot); }
    .count { font-size: 11px; padding: 0 7px; border-radius: 999px; background: var(--warn-dot); color: #fff; font-weight: 700; }
    .readonly { margin-top: 16px; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; }
    .menu-wrap { position: relative; }
    .menu { position: absolute; left: 0; top: calc(100% + 6px); z-index: 10; min-width: 230px; padding: 6px; display: grid; gap: 2px; box-shadow: var(--shadow-lg); }
    .menu-title { font-size: 12px; color: var(--muted); padding: 6px 8px; }
    .menu button { justify-content: space-between; }
    .lockinfo { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; }
    .card-head a { font-weight: 650; font-size: 13px; }
    tr.current td { background: color-mix(in srgb, var(--ok-bg) 45%, transparent); }
    .msg { font-size: 12.5px; color: var(--warn); margin-top: 4px; }
    .row-bad .msg { color: var(--bad); }
    .hint { font-size: 12.5px; color: var(--muted); }
    p.hint { margin: 10px 2px 0; }
    .migs { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .mig { display: flex; align-items: center; gap: 10px; padding: 10px 20px; border-bottom: 1px solid var(--border); }
    .mig:last-child { border-bottom: 0; }
    .mig .faint { margin-left: auto; font-size: 12px; }
    .mig.pending { background: color-mix(in srgb, var(--warn-bg) 50%, transparent); }
    .mig-act { padding: 12px 20px; }
    .ok-ic { color: var(--ok); }
    .empty.small { padding: 20px; }
    .config dl { display: grid; grid-template-columns: 220px 1fr; margin: 0; }
    .config dt, .config dd { padding: 11px 20px; border-bottom: 1px solid var(--border); margin: 0; }
    .config dt { color: var(--muted); font-weight: 600; }
    .config dt:nth-last-child(2), .config dd:last-child { border-bottom: 0; }
    @media (max-width: 1250px) { .facts { grid-template-columns: 1fr 1fr; } .layout { grid-template-columns: 1fr; } .subnav { position: static; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); } .sub-group { display: none; } }
    @media (max-width: 760px) {
      .topbar { display: none; }
      .hero { flex-wrap: wrap; gap: 12px 14px; padding: 16px; }
      .hero .thumb.lg { width: 46px; height: 46px; font-size: 20px; }
      .hero-text { flex: 1; }
      .title { font-size: 19px; flex-wrap: wrap; gap: 6px; }
      .hero-sub { flex-wrap: wrap; gap: 6px 8px; font-size: 13px; }
      .hero-sub .faint { display: none; }
      .selectors { flex-basis: 100%; margin: 0; justify-content: flex-start; flex-direction: column; gap: 8px; }
      .layout { gap: 12px; margin-top: 12px; }
      .subnav { position: sticky; top: 56px; z-index: 5; display: flex; overflow-x: auto; scrollbar-width: none; padding: 6px; gap: 4px; border-radius: 14px; background: color-mix(in srgb, var(--surface) 94%, transparent); backdrop-filter: blur(10px); }
      .subnav::-webkit-scrollbar { display: none; }
      .subnav a { flex: none; padding: 8px 12px; gap: 8px; font-size: 13.5px; }
      .subnav a:not(.active) hangar-icon { display: none; }
      .facts { gap: 10px; }
      .fact { padding: 12px 14px; }
      .fact-main { font-size: 16px; }
      .fact-main.mono { font-size: 15px; }
      .actions { margin-top: 12px; }
      .actions .card-head .hint { display: none; }
      .act-grid { grid-template-columns: 1fr 1fr; gap: 8px; padding: 12px; }
      .act { grid-template-columns: 1fr; justify-items: start; row-gap: 6px; padding: 12px; }
      .act-ic { grid-row: auto; width: 36px; height: 36px; }
      .act-d { display: none; }
      .menu { left: auto; right: 0; min-width: 210px; }
      .migs { grid-template-columns: 1fr; }
      .mig { padding: 10px 16px; flex-wrap: wrap; }
      .config dl { grid-template-columns: 1fr; }
      .config dt { padding: 10px 16px 0; border-bottom: 0; font-size: 12.5px; }
      .config dd { padding: 2px 16px 10px; overflow-wrap: anywhere; }
    }
  `,
})
export class AppDetailPage {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  protected readonly session = inject(Session);
  protected readonly viewport = inject(Viewport);
  readonly app = input.required<string>();
  readonly env = input<string>();
  readonly unit = input<string>();
  readonly tab = input<string>();
  /** Respaldo marcado al llegar desde Backups (enlace Restaurar). */
  readonly snapshot = input<string>();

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
  protected readonly tabs = computed(() => {
    const admin = this.session.can('admin');
    // En el celular no hay variables ni entornos: son de administración (D-086).
    const desk = !this.viewport.mobile();
    const api = this.isApi();
    const t = (id: Tab, label: string, icon: string, count = 0, group = '') => ({ id, label, icon, count, group });
    return [
      t('resumen', 'Resumen', 'home'),
      t('releases', 'Releases', 'git', 0, 'Código'),
      t('deploys', 'Deploys', 'rocket'),
      ...(api ? [t('migrations', 'Migraciones', 'layers', this.pendingCount())] : []),
      t('logs', 'Logs', 'terminal', 0, 'Operación'),
      ...(api ? [t('database', 'Base de datos', 'db')] : []),
      ...(api && admin && desk ? [t('vars', 'Variables', 'key')] : []),
      t('config', 'Configuración', 'settings', 0, 'Ajustes'),
      ...(admin && desk ? [t('environments', 'Entornos', 'layers')] : []),
    ];
  });
  protected readonly currentTab = computed<Tab>(() => {
    const t = this.tab();
    return this.tabs().some((x) => x.id === t) ? (t as Tab) : 'resumen';
  });
  protected readonly envNames = computed(() => this.envs().map((e) => e.env));
  protected readonly envInfo = computed(() =>
    (this.group()?.envs ?? [])
      .map((e) => ({ env: e.env, units: e.units.map((u) => ({ ...(/\/([a-z0-9]+)@/.exec(u.ref)?.[1] ? { component: /\/([a-z0-9]+)@/.exec(u.ref)![1] } : {}), ...(u.domain ? { domain: u.domain } : {}) })) }))
      .sort((a, b) => envOrder(a.env) - envOrder(b.env)),
  );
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
    // Celular: las pestañas son una fila deslizable; la activa siempre queda a la vista.
    effect(() => {
      this.currentTab();
      this.tabs();
      this.detail();
      if (!this.viewport.mobile()) return;
      setTimeout(() => {
        const nav = document.querySelector<HTMLElement>('.subnav');
        const active = nav?.querySelector<HTMLElement>('a.active');
        if (nav && active) nav.scrollTo({ left: active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2, behavior: 'smooth' });
      }, 60);
    });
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

  reload(): void {
    this.reloadKey.update((n) => n + 1);
  }

  envChanged(env: string | null): void {
    this.reload();
    void this.router.navigate([], { queryParams: env ? { env, tab: null } : { env: null }, queryParamsHandling: 'merge' });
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
