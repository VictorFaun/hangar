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
  shared_dirs: 'Carpetas que se conservan',
};

@Component({
  selector: 'hangar-app-detail',
  imports: [RouterLink, NgTemplateOutlet, LogsView, Icon, VarsPanel, DatabasePanel, RegistryEditor, EnvironmentsPanel],
  template: `
    <header class="head">
      <div class="crumbs"><a routerLink="/apps">Apps</a><hangar-icon name="chevron" [size]="12" /><span>{{ app() }}</span></div>
      <div class="head-row">
        <div class="head-text">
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
            <div class="head-sub">
              <span class="pill {{ stateTone(st.state) }}">{{ st.state }}</span>
              <a [href]="'https://' + st.domain" target="_blank" rel="noopener noreferrer">{{ st.domain }} <hangar-icon name="external" [size]="12" /></a>
              <span class="faint">{{ isApi() ? 'API Node' : 'Web estática' }}</span>
            </div>
          }
        </div>
        <div class="selectors">
          @if (session.can('admin')) {
            <a class="btn sm connect" [routerLink]="['/apps', app(), 'conectar']"><hangar-icon name="git" [size]="14" />Conectar repo</a>
          }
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
      </div>
    </header>

    <div class="page">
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
                <div class="card facts">
                  <div class="fact">
                    <span class="label">Release activa</span>
                    <span class="fact-main sha">{{ rel(d.status?.release).sha || '—' }}</span>
                    <span class="fact-sub">{{ rel(d.status?.release).date }} @if (activeRelease()?.branch) {· {{ activeRelease()!.branch }}}</span>
                  </div>
                  <div class="fact">
                    <span class="label">Último deploy</span>
                    <span class="fact-main">{{ d.status?.last_deploy ? ago(d.status?.last_deploy) : '—' }}</span>
                    @if (d.status?.last_result) {
                      <span class="fact-sub"><span class="pill plain {{ resultTone(d.status?.last_result) }}">{{ resultText[d.status!.last_result!] }}</span></span>
                    }
                  </div>
                  <div class="fact">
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
                  <div class="fact">
                    <span class="label">Deploy</span>
                    <span class="fact-main">{{ d.config['branch'] ? 'automático' : 'manual' }}</span>
                    <span class="fact-sub">@if (d.config['branch']) {<hangar-icon name="branch" [size]="13" /> {{ d.config['branch'] }}} @else {sin rama}</span>
                  </div>
                </div>

                @if (session.can('operador')) {
                  <div class="card actions">
                    <div class="card-head"><h2>Acciones</h2><span class="hint desk">Cada una confirma y muestra su comando antes de correr</span></div>
                    <div class="act-row" (mouseleave)="cmd.set('')" (focusout)="cmd.set('')">
                      @if (isApi()) {
                        <button (click)="restart()" [disabled]="!!busy() || !isOnline()" (mouseenter)="cmd.set('hangar restart ' + ref())" (focus)="cmd.set('hangar restart ' + ref())">
                          @if (busy() === 'restart') {<span class="spinner"></span>} @else {<hangar-icon name="restart" [size]="16" />}Reiniciar
                        </button>
                      }
                      @if (isPaused()) {
                        <button (click)="resume()" [disabled]="!!busy()" (mouseenter)="cmd.set('hangar resume ' + ref())" (focus)="cmd.set('hangar resume ' + ref())">
                          @if (busy() === 'resume') {<span class="spinner"></span>} @else {<hangar-icon name="play" [size]="16" />}Reanudar
                        </button>
                      } @else {
                        <button (click)="pause()" [disabled]="!!busy()" (mouseenter)="cmd.set('hangar pause ' + ref())" (focus)="cmd.set('hangar pause ' + ref())">
                          @if (busy() === 'pause') {<span class="spinner"></span>} @else {<hangar-icon name="pause" [size]="16" />}Pausar
                        </button>
                      }
                      @if (isApi()) {
                        <button [class.primary]="pendingCount() > 0" (click)="migrate()" [disabled]="!!busy() || !pendingCount()" (mouseenter)="cmd.set('hangar migrate ' + ref())" (focus)="cmd.set('hangar migrate ' + ref())">
                          @if (busy() === 'migrate') {<span class="spinner"></span>} @else {<hangar-icon name="layers" [size]="16" />}
                          {{ pendingCount() ? 'Migrar ' + pendingCount() + ' pendiente' + (pendingCount() === 1 ? '' : 's') : migs()?.unknown ? 'Migra en cada deploy' : 'Migraciones al día' }}
                        </button>
                        <button (click)="backup()" [disabled]="!!busy()" (mouseenter)="cmd.set('hangar db backup ' + ref())" (focus)="cmd.set('hangar db backup ' + ref())">
                          @if (busy() === 'backup') {<span class="spinner"></span>} @else {<hangar-icon name="save" [size]="16" />}Backup ahora
                        </button>
                      }
                      @if (promoteTargets().length) {
                        <div class="menu-wrap">
                          <button (click)="menuOpen.set(!menuOpen())" [disabled]="!!busy()" aria-haspopup="menu" [attr.aria-expanded]="menuOpen()" (mouseenter)="cmd.set('hangar promote ' + promoteBase() + ' --from ' + currentEnv() + ' --to …')" (focus)="cmd.set('hangar promote ' + promoteBase() + ' --from ' + currentEnv() + ' --to …')">
                            @if (busy() === 'promote') {<span class="spinner"></span>} @else {<hangar-icon name="arrowUp" [size]="16" />}Promover a…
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
                    </div>
                    <div class="cmdline" aria-live="polite"><b>{{ cmd() || 'hangar status ' + ref() }}</b></div>
                  </div>
                } @else {
                  <div class="readonly"><hangar-icon name="shield" [size]="14" /> Solo lectura: tu rol es lector.</div>
                }

                <div class="card section">
                  <div class="card-head"><h2>Deploys recientes</h2><a [routerLink]="[]" [queryParams]="{ tab: 'deploys' }" queryParamsHandling="merge">Ver todos</a></div>
                  <ng-container *ngTemplateOutlet="deploysTable; context: { list: d.deploys.slice(0, 5) }" />
                </div>

                @if (session.can('operador') && isApi() && !isProtected()) {
                  <div class="card danger-zone">
                    <div class="card-head"><h2>Zona peligrosa</h2></div>
                    <div class="dz-row">
                      <div>
                        <strong>Reiniciar la base</strong>
                        <p class="hint">Vacía la base de {{ ref() }}, aplica las migraciones y carga los datos de ejemplo. Los datos actuales se pierden. Solo en entornos no protegidos.</p>
                      </div>
                      <button class="danger-ghost" (click)="reset()" [disabled]="!!busy()">
                        @if (busy() === 'reset') {<span class="spinner"></span>} @else {<hangar-icon name="wipe" [size]="16" />}Reiniciar base
                      </button>
                    </div>
                    <div class="cmdline"><b>hangar db reset {{ ref() }}</b></div>
                  </div>
                }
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
                          <td class="sha">{{ r.release }}</td>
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
                            @if (!r.current && session.can('admin')) {
                              <button class="sm danger-ghost desk del" (click)="deleteRelease(r.release)" [disabled]="!!busy()" title="Eliminar esta release" [attr.aria-label]="'Eliminar la release ' + r.release">
                                @if (busy() === 'delete:' + r.release) {<span class="spinner"></span>} @else {<hangar-icon name="trash" [size]="14" />}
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
                  @if (m.unknown) {
                    <div class="card">
                      <div class="card-head"><h2>Estado de las migraciones</h2><span class="hint">release {{ rel(m.release).sha }} · {{ m.tool }}</span></div>
                      @if (m.output) {
                        <pre class="mig-out">{{ m.output }}</pre>
                      } @else {
                        <div class="empty small">Esta app migra con su propio comando, que corre en cada deploy. hangar no puede ver qué migraciones faltan. Para verlas aquí, agrega <span class="mono">status_command</span> en Configuración.</div>
                      }
                    </div>
                  } @else {
                  <div class="migs">
                    <div class="card">
                      <div class="card-head"><h2>Pendientes</h2><span class="hint">release {{ rel(m.release).sha }} · {{ m.tool }}</span></div>
                      @for (p of m.pending; track p) {
                        <div class="mig pending"><span class="dot warn"></span><span class="mono">{{ p }}</span></div>
                      } @empty {
                        <div class="empty small">Sin migraciones pendientes.</div>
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
                  }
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
            <div class="card facts">
              @for (i of [1, 2, 3, 4]; track i) {
                <div class="fact"><div class="skeleton" style="height: 52px"></div></div>
              }
            </div>
          }
        </section>
      </div>
    </div>

    <ng-template #deploysTable let-list="list">
      <table class="grid">
        <thead>
          <tr><th>Resultado</th><th>Cuándo</th><th>Tipo</th><th>Release</th><th>Rama</th><th>Por</th><th class="r">Duración</th></tr>
        </thead>
        <tbody>
          @for (x of list; track x.at + x.release) {
            <tr [class.row-warn]="resultTone(x.result) === 'warn'" [class.row-bad]="resultTone(x.result) === 'bad'">
              <td>
                <span class="pill {{ resultTone(x.result) }}">{{ resultText[x.result] ?? x.result }}</span>
                @if (x.message) {
                  <div class="msg">{{ x.message }}</div>
                }
              </td>
              <td class="nowrap" [title]="when(x.at)">{{ ago(x.at) }}</td>
              <td class="nowrap"><hangar-icon [name]="kindIcon(x.kind)" [size]="14" class="faint" /> {{ kindText[x.kind ?? 'deploy'] }}</td>
              <td class="nowrap"><span class="sha">{{ rel(x.release).sha }}</span><span class="faint"> {{ rel(x.release).date }}</span></td>
              <td class="desk">{{ x.branch ?? '—' }}</td>
              <td class="nowrap"><span class="tag">{{ originText[x.origin] ?? x.origin }}</span><span class="muted"> {{ x.actor }}</span></td>
              <td class="r num nowrap desk">{{ duration(x.duration_ms) }}</td>
            </tr>
          } @empty {
            <tr><td colspan="7" class="empty">Sin deploys registrados.</td></tr>
          }
        </tbody>
      </table>
    </ng-template>
  `,
  styles: `
    .del { margin-left: 6px; }
    .head { padding: 20px 32px 16px; border-bottom: 1px solid var(--border); }
    .head-row { display: flex; align-items: flex-end; gap: 18px; flex-wrap: wrap; }
    .head-text { display: grid; gap: 6px; min-width: 0; flex: 1; }
    .title { display: flex; align-items: center; gap: 10px; font-size: 24px; }
    .head-sub { display: flex; align-items: center; gap: 14px; font-size: 13.5px; }
    .head-sub a { display: inline-flex; align-items: center; gap: 4px; font-weight: 560; }
    .selectors { display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; align-items: center; }
    .connect { white-space: nowrap; }
    .gap { margin-bottom: 16px; }
    .layout { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 24px; align-items: start; }
    .subnav { padding: 6px; display: grid; gap: 1px; position: sticky; top: 16px; }
    .sub-group { font-size: 11px; font-weight: 650; color: var(--faint); text-transform: uppercase; letter-spacing: 0.07em; padding: 12px 10px 4px; }
    .subnav a { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border-radius: var(--radius-sm); color: var(--text-2); font-weight: 560; text-decoration: none; border: 1px solid transparent; }
    .subnav a hangar-icon { color: var(--faint); }
    .subnav a:hover { background: var(--surface-hover); }
    .subnav a.active { background: var(--surface-2); border-color: var(--border-strong); color: var(--text); }
    .subnav a.active hangar-icon { color: var(--accent); }
    .subnav .count { margin-left: auto; font-size: 11px; padding: 0 7px; border-radius: 999px; background: var(--warn-dot); color: #15191d; font-weight: 700; }
    .content { min-width: 0; }
    .facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .fact { padding: 14px 16px; display: grid; gap: 4px; align-content: start; border-left: 1px solid var(--border); min-width: 0; }
    .fact:first-child { border-left: 0; }
    .facts .label { font-size: 11.5px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; }
    .fact-main { font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
    .fact-main.sha { font-size: 16px; }
    .fact-main small { font-size: 12px; color: var(--muted); font-weight: 500; }
    .fact-sub { font-size: 12.5px; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; }
    .actions { margin-top: 16px; }
    .act-row { display: flex; flex-wrap: wrap; gap: 8px; padding: 14px 16px; }
    .readonly { margin-top: 16px; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; }
    .menu-wrap { position: relative; }
    .menu { position: absolute; left: 0; top: calc(100% + 6px); z-index: 10; min-width: 230px; padding: 6px; display: grid; gap: 2px; box-shadow: var(--shadow-lg); border-color: var(--border-strong); transform-origin: top; animation: unfold 0.16s var(--ease); }
    .menu-title { font-size: 12px; color: var(--muted); padding: 6px 8px; }
    .menu button { justify-content: space-between; }
    .lockinfo { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; }
    .card-head a { font-weight: 600; font-size: 13px; }
    tr.current td { background: var(--ok-bg); }
    .msg { font-size: 12.5px; color: var(--warn); margin-top: 4px; max-width: 360px; }
    .row-bad .msg { color: var(--bad); }
    .hint { font-size: 12.5px; color: var(--muted); }
    p.hint { margin: 10px 2px 0; }
    .dz-row { display: flex; align-items: center; gap: 20px; padding: 14px 16px; }
    .dz-row > div { flex: 1; }
    .dz-row p.hint { margin: 4px 0 0; max-width: 70ch; }
    .migs { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .migs { align-items: start; }
    .mig-out { margin: 0; padding: 14px 16px; max-height: 70vh; overflow: auto; font-size: 12.5px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
    .mig .mono { min-width: 0; overflow-wrap: anywhere; }
    .mig .faint { white-space: nowrap; }
    .mig { display: flex; align-items: center; gap: 10px; padding: 9px 16px; border-bottom: 1px solid var(--border); }
    .mig:last-child { border-bottom: 0; }
    .mig .faint { margin-left: auto; font-size: 12px; }
    .mig.pending { background: var(--warn-bg); }
    .mig-act { padding: 12px 16px; }
    .ok-ic { color: var(--ok); }
    .empty.small { padding: 20px; }
    .config dl { display: grid; grid-template-columns: 220px 1fr; margin: 0; }
    .config dt, .config dd { padding: 9px 16px; border-bottom: 1px solid var(--border); margin: 0; }
    .config dt { color: var(--muted); }
    .config dt:nth-last-child(2), .config dd:last-child { border-bottom: 0; }
    @media (max-width: 1250px) { .facts { grid-template-columns: 1fr 1fr; } .fact:nth-child(3) { border-left: 0; } .fact:nth-child(n + 3) { border-top: 1px solid var(--border); } .layout { grid-template-columns: 1fr; } .subnav { position: static; display: flex; flex-wrap: wrap; } .sub-group { display: none; } }
    @media (max-width: 760px) {
      .head { padding: 14px 14px 12px; }
      .head .crumbs { display: none; }
      .title { font-size: 20px; flex-wrap: wrap; gap: 6px; }
      .head-sub { flex-wrap: wrap; gap: 6px 12px; font-size: 13px; }
      .head-sub .faint { display: none; }
      .selectors { flex-basis: 100%; justify-content: flex-start; flex-direction: column; gap: 8px; }
      .layout { gap: 12px; }
      .subnav { position: sticky; top: 52px; z-index: 5; display: flex; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; padding: 4px; gap: 2px; background: var(--surface); }
      .subnav::-webkit-scrollbar { display: none; }
      .subnav a { flex: none; padding: 8px 12px; gap: 8px; font-size: 13.5px; }
      .subnav a:not(.active) hangar-icon { display: none; }
      .fact { padding: 10px 12px; }
      .fact-main { font-size: 16px; }
      .actions { margin-top: 12px; }
      .act-row { display: grid; grid-template-columns: 1fr 1fr; padding: 12px; }
      .act-row > *, .act-row .menu-wrap button { width: 100%; }
      .menu { left: auto; right: 0; min-width: 210px; }
      .dz-row { flex-direction: column; align-items: stretch; gap: 12px; padding: 12px 14px; }
      .migs { grid-template-columns: 1fr; }
      .mig { padding: 10px 14px; flex-wrap: wrap; }
      .config dl { grid-template-columns: 1fr; }
      .config dt { padding: 10px 14px 0; border-bottom: 0; font-size: 12.5px; }
      .config dd { padding: 2px 14px 10px; overflow-wrap: anywhere; }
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
  /** Comando de la acción bajo el puntero o con el foco: se muestra en la costura del panel. */
  protected readonly cmd = signal('');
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
        if (Array.isArray(v)) return { key, value: v.length ? v.join(', ') : '—', mono: v.length > 0 };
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

  protected promoteBase(): string {
    const comp = this.component();
    return `${this.app()}${comp ? `/${comp}` : ''}`;
  }

  protected ref(): string {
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

  async deleteRelease(release: string): Promise<void> {
    const p = releaseParts(release);
    const ok = await this.dialogs.confirm({
      title: `Eliminar la release ${p.sha}`,
      body: `Borra del servidor la release del ${p.date} de ${this.ref()}. La activa sigue igual, pero ya no podrás volver a esta sin desplegarla de nuevo. Pide tu código TOTP.`,
      detail: `hangar release delete ${this.ref()} ${release}`,
      confirmText: 'Eliminar',
      danger: true,
      icon: 'trash',
      ...(this.isProtected() ? { typeToConfirm: this.app() } : {}),
    });
    if (!ok) return;
    this.busy.set(`delete:${release}`);
    try {
      const r = await this.api.send('DELETE', this.url(`releases/${encodeURIComponent(release)}`), this.isProtected() ? { confirm: this.app() } : {}, `Eliminar una release de ${this.ref()} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.toasts.show('ok', `Release ${p.sha} eliminada`, this.ref());
      this.reload();
    } catch (e) {
      this.toasts.show('bad', 'No se pudo eliminar', errorText(e));
    } finally {
      this.busy.set(null);
    }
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
