import { Component, computed, effect, inject, input, signal, type OnDestroy, type OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, Session } from '../api';
import { ago, envOrder, releaseParts, resultTone, RESULT_TEXT, stateTone, uptime, when } from '../format';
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
  type: 'api' | 'static' | 'project';
  rows: Row[];
  envs: { env: string; tone: string }[];
  problems: number;
}

type Filter = 'all' | 'problems' | 'paused';

interface Cell {
  env: string;
  row: Row;
  tone: string;
  text: string;
  meta: string;
  metaTone: string;
}

interface MatrixRow {
  key: string;
  app: string;
  component?: string;
  type: string;
  cells: (Cell | null)[];
  problem: boolean;
  last?: string;
}

/** Inicio (titular de estado, servidor, incidentes y matriz de entornos) y Apps (la lista completa con búsqueda). */
@Component({
  selector: 'hangar-home',
  imports: [RouterLink, Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        @if (list()) {
          <h1>Apps</h1>
          <div class="sub">{{ apps().length }} apps · {{ rows().length }} entornos en este servidor</div>
        } @else {
          <h1 class="headline">
            @if (rows().length || !loading()) {
              <span class="pill big" [class.ok]="counts().problems === 0" [class.warn]="counts().problems > 0" aria-hidden="true"></span>
            }
            @if (counts().problems > 0) {
              {{ counts().problems }} {{ counts().problems === 1 ? 'entorno necesita' : 'entornos necesitan' }} atención
            } @else if (rows().length) {
              Todo funciona
            } @else if (loading()) {
              Revisando el servidor…
            } @else {
              Tu servidor está listo
            }
          </h1>
          <div class="sub">
            @if (sys(); as s) {
              {{ rows().length }} entornos en {{ apps().length }} apps · {{ s.hostname }} encendido hace {{ uptime(s.uptime_s) }}
            } @else {
              Conectando con el servidor…
            }
          </div>
        }
      </div>
      <span class="updated faint" aria-live="polite">{{ updatedText() }}</span>
      <button class="sm refresh" (click)="load()" [disabled]="loading()" aria-label="Actualizar">
        @if (loading()) {
          <span class="spinner"></span>
        } @else {
          <hangar-icon name="refresh" [size]="15" />
        }
        <span class="refresh-label">Actualizar</span>
      </button>
      @if (session.can('admin') && list()) {
        <button class="primary sm desk" (click)="newApp()"><hangar-icon name="plus" [size]="15" />Nueva app</button>
      }
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      @if (!list()) {
        <section class="card strip" aria-label="Servidor">
          @if (sys(); as s) {
            @for (m of meters(s); track m.label) {
              <div class="cell">
                <span class="k">{{ m.label }}</span>
                <span class="v num" [class.hot]="m.value >= 90" [class.warm]="m.value >= 75 && m.value < 90">{{ m.value }}<small>%</small></span>
                <span class="bar" aria-hidden="true"><i [style.width.%]="m.value" [class.hot]="m.value >= 90" [class.warm]="m.value >= 75 && m.value < 90"></i></span>
                <span class="h num">{{ m.hint }}</span>
              </div>
            }
            <div class="cell">
              <span class="k">Entornos</span>
              <span class="v num">{{ counts().online }}<small> de {{ rows().length }} activos</small></span>
              <span class="h tally">
                <span class="pill">{{ counts().paused }} en pausa</span>
                <span class="pill" [class.warn]="counts().problems > 0">{{ counts().problems }} con problemas</span>
              </span>
            </div>
            <div class="cell wide">
              <span class="k">Último deploy</span>
              @if (latest(); as l) {
                <span class="v">{{ ago(l.unit.last_deploy) }}</span>
                <a class="h latest" [routerLink]="['/apps', l.app]" [queryParams]="{ env: l.env, unit: l.component, tab: 'deploys' }"><span class="mono">{{ l.unit.ref }}</span> <span class="pill {{ resultTone(l.unit.last_result) }}">{{ resultText[l.unit.last_result ?? 'ok'] }}</span></a>
              } @else {
                <span class="v faint">—</span>
              }
            </div>
            <div class="cell versions">
              <span class="k">Versiones</span>
              <dl>
                <dt>hangar</dt><dd class="mono">{{ s.versions.hangar }}</dd>
                <dt>node</dt><dd class="mono">{{ s.versions.node_tool }}</dd>
                <dt>nginx</dt><dd class="mono">{{ s.versions.nginx ?? '—' }}</dd>
              </dl>
            </div>
          } @else {
            <div class="cell"><div class="skeleton" style="height: 58px"></div></div>
          }
        </section>

        @if (sys()?.update; as u) {
          <section class="card update" aria-label="Versión nueva de hangar">
            <hangar-icon name="rocket" [size]="18" />
            <div class="u-text">
              <strong>Hay una versión nueva de hangar: {{ u.latest }}</strong>
              <span>
                @if (!session.can('admin')) {
                  Activa: {{ sys()!.versions.hangar }}. Un administrador puede instalarla desde Servidor.
                } @else if (u.blocked) {
                  {{ u.blocked }}.
                } @else {
                  Activa: {{ sys()!.versions.hangar }}. Actualizar no reinicia tus apps.
                }
              </span>
            </div>
            @if (session.can('admin')) {
              <a class="btn-link primary" routerLink="/servidor">{{ u.blocked ? 'Ver detalles' : 'Ver y actualizar' }}<hangar-icon name="chevron" [size]="14" /></a>
            }
          </section>
        }

        @if (problems().length) {
          <section class="card attention">
            <div class="card-head"><h2>Necesita atención</h2><span class="hint">{{ problems().length }} {{ problems().length === 1 ? 'entorno' : 'entornos' }}</span></div>
            @for (p of problems(); track p.unit.ref) {
              <div class="incident">
                <span class="pill {{ problemTone(p) }}" aria-hidden="true"></span>
                <div class="i-text">
                  <a class="mono ref" [routerLink]="['/apps', p.app]" [queryParams]="{ env: p.env, unit: p.component }">{{ p.unit.ref }}</a>
                  <span>
                    @if (stateTone(p.unit.state) === 'bad') {
                      El proceso está «{{ p.unit.state }}».
                    } @else if (p.unit.last_result === 'reverted') {
                      El deploy de {{ ago(p.unit.last_deploy) }} no pasó el healthcheck y volvió solo a la release anterior.
                    } @else {
                      El deploy de {{ ago(p.unit.last_deploy) }} falló ({{ resultText[p.unit.last_result ?? ''] ?? p.unit.last_result }}); la release anterior sigue activa.
                    }
                  </span>
                </div>
                <div class="i-act">
                  <a class="btn-link" [routerLink]="['/apps', p.app]" [queryParams]="{ env: p.env, unit: p.component, tab: 'logs' }"><hangar-icon name="terminal" [size]="15" />Logs</a>
                  <a class="btn-link primary" [routerLink]="['/apps', p.app]" [queryParams]="{ env: p.env, unit: p.component, tab: 'deploys' }">Ver deploys<hangar-icon name="chevron" [size]="14" /></a>
                </div>
              </div>
            }
          </section>
        }
      }

      <section [class.card]="!list()" [class.matrix-card]="!list()">
        <div class="list-head" [class.card-head]="!list()">
          @if (!list()) {
            <h2>Entornos</h2>
          }
          <div class="tools">
            <div class="search">
              <hangar-icon name="search" [size]="15" />
              <input placeholder="Filtrar por app o dominio" [value]="query()" (input)="query.set($any($event.target).value)" aria-label="Filtrar por app o dominio" />
            </div>
            <div class="segmented" aria-label="Filtro">
              <button [class.active]="filter() === 'all'" (click)="filter.set('all')">Todos</button>
              <button [class.active]="filter() === 'problems'" (click)="filter.set('problems')">Con problemas @if (counts().problems) {<span class="badge num">{{ counts().problems }}</span>}</button>
              <button [class.active]="filter() === 'paused'" (click)="filter.set('paused')">En pausa</button>
            </div>
          </div>
        </div>

        @if (loading() && apps().length === 0) {
          <div class="pad"><div class="skeleton" style="height: 180px"></div></div>
        } @else if (apps().length === 0) {
          <div class="empty-card">
            <h2>Todavía no hay apps</h2>
            <p class="muted">Crea la primera con el asistente: registra los dominios, la base y el certificado.</p>
            @if (session.can('admin')) {
              <button class="primary desk" (click)="newApp()"><hangar-icon name="plus" />Nueva app</button>
            }
          </div>
        } @else if (!list()) {
          @if (matrix().rows.length === 0) {
            <p class="empty">Nada coincide con el filtro.</p>
          } @else {
            <table class="matrix">
              <thead>
                <tr>
                  <th scope="col">App</th>
                  @for (e of matrix().envs; track e) {
                    <th scope="col">{{ e }}</th>
                  }
                  <th scope="col" class="r">Último deploy</th>
                </tr>
              </thead>
              <tbody>
                @for (m of matrix().rows; track m.key) {
                  <tr [class.problem]="m.problem">
                    <th scope="row">
                      <a [routerLink]="['/apps', m.app]" class="app-name">{{ m.app }}@if (m.component) {<span class="faint">/{{ m.component }}</span>}</a>
                      <span class="kind">{{ m.type }}</span>
                    </th>
                    @for (c of m.cells; track $index) {
                      <td>
                        @if (c) {
                          <a class="cell-link" [routerLink]="['/apps', c.row.app]" [queryParams]="{ env: c.env, unit: c.row.component }" [title]="c.row.unit.domain ?? ''">
                            <span class="tag env-{{ c.env }} phone-env">{{ c.env }}</span>
                            <span class="pill {{ c.tone }}">{{ c.text }}</span>
                            <span class="meta num {{ c.metaTone }}">{{ c.meta }}</span>
                          </a>
                        } @else {
                          <span class="none" aria-label="sin entorno">—</span>
                        }
                      </td>
                    }
                    <td class="r num last">{{ m.last ? ago(m.last) : '—' }}</td>
                  </tr>
                }
              </tbody>
            </table>
            <p class="legend">
              <span class="pill ok">funciona</span>
              <span class="pill warn">advertencia: revertido o reiniciando</span>
              <span class="pill bad">caído o con error</span>
              <span class="pill">en pausa o detenido</span>
            </p>
          }
        } @else if (groups().length === 0) {
          <div class="card empty-card"><p class="muted">Nada coincide con la búsqueda o el filtro.</p></div>
        } @else {
          <div class="apps">
            @for (g of groups(); track g.name) {
              <article class="card app" [class.has-problem]="g.problems > 0">
                <div class="app-top">
                  <span class="thumb">{{ g.name.slice(0, 1).toUpperCase() }}</span>
                  <div class="app-title">
                    <a class="name" [routerLink]="['/apps', g.name]">{{ g.name }}</a>
                    <span class="muted kind-line">{{ g.type === 'project' ? 'Proyecto web + API' : g.type === 'api' ? 'API Node' : 'Web estática' }} · {{ g.rows.length }} {{ g.rows.length === 1 ? 'entorno' : 'entornos' }}</span>
                  </div>
                  <div class="chips">
                    @for (e of g.envs; track e.env) {
                      <span class="pill {{ e.tone }}">{{ e.env }}</span>
                    }
                  </div>
                  <a class="btn-link manage" [routerLink]="['/apps', g.name]">Administrar<hangar-icon name="chevron" [size]="14" /></a>
                </div>
                <div class="units" role="list">
                  @for (r of g.rows; track r.unit.ref) {
                    <a class="unit" role="listitem" [class.warn]="resultTone(r.unit.last_result) === 'warn'" [class.bad]="resultTone(r.unit.last_result) === 'bad'" [routerLink]="['/apps', r.app]" [queryParams]="{ env: r.env, unit: r.component }">
                      <span class="u-env">
                        <span class="tag env-{{ r.env }}">{{ r.env }}</span>
                        @if (r.component) {
                          <span class="comp">{{ r.component }}</span>
                        }
                      </span>
                      <span class="u-domain">{{ r.unit.domain ?? '—' }}</span>
                      <span class="u-rel nowrap">
                        @if (r.unit.release) {
                          <span class="sha">{{ rel(r.unit.release).sha }}</span><span class="faint"> {{ rel(r.unit.release).date }}</span>
                        } @else {
                          <span class="faint">sin release</span>
                        }
                      </span>
                      <span class="u-state nowrap">
                        <span class="pill {{ stateTone(r.unit.state) }}">{{ r.unit.state }}</span>
                        @if (r.unit.restarts) {
                          <span class="restarts num" title="Reinicios de PM2">{{ r.unit.restarts }} reinicios</span>
                        }
                      </span>
                      <span class="u-res nowrap num">
                        @if (r.unit.cpu !== undefined) {
                          {{ r.unit.cpu }}% <span class="faint">· {{ r.unit.memory_mb }} MB</span>
                        }
                      </span>
                      <span class="u-when nowrap" [title]="when(r.unit.last_deploy)">
                        @if (r.unit.last_result && r.unit.last_result !== 'ok') {
                          <span class="pill {{ resultTone(r.unit.last_result) }}">{{ resultText[r.unit.last_result] ?? r.unit.last_result }}</span>
                        } @else if (r.unit.last_deploy) {
                          {{ ago(r.unit.last_deploy) }}
                        }
                      </span>
                      <hangar-icon name="chevron" [size]="15" class="faint u-go" />
                    </a>
                  }
                </div>
              </article>
            }
          </div>
        }
      </section>
    </div>
  `,
  styles: `
    .updated { font-size: 12.5px; }
    .headline { display: flex; align-items: center; gap: 12px; font-size: 24px; }
    .pill.big::before { width: 14px; height: 14px; }
    .pill.big.warn::before { width: 17px; height: 15px; }
    .strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.1fr) minmax(0, 1.4fr) minmax(0, 1fr); }
    .cell { display: grid; align-content: start; gap: 4px; padding: 14px 16px; border-left: 1px solid var(--border); min-width: 0; }
    .cell:first-child { border-left: 0; }
    .k { font-size: 11.5px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; color: var(--muted); }
    .v { font-size: 22px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.2; color: var(--data); }
    .cell.wide .v { color: var(--text); }
    .v small { font-size: 13px; font-weight: 500; color: var(--muted); letter-spacing: 0; }
    .v.warm { color: var(--warn); }
    .v.hot { color: var(--bad); }
    .bar { height: 3px; background: var(--border); border-radius: 2px; overflow: hidden; margin: 2px 0; }
    .bar i { display: block; height: 100%; background: var(--data); }
    .bar i.warm { background: var(--warn-dot); }
    .bar i.hot { background: var(--bad-dot); }
    .h { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tally { display: flex; flex-wrap: wrap; gap: 2px 12px; white-space: normal; }
    .tally .pill { font-size: 12px; font-weight: 500; }
    .latest { display: flex; align-items: center; gap: 8px; color: var(--text-2); }
    .latest:hover { text-decoration: none; color: var(--text); }
    .latest .mono { overflow: hidden; text-overflow: ellipsis; }
    .versions dl { display: grid; grid-template-columns: auto 1fr; gap: 1px 10px; margin: 2px 0 0; font-size: 12.5px; }
    .versions dt { color: var(--muted); font-family: var(--mono); font-size: 12px; }
    .versions dd { margin: 0; text-align: right; color: var(--text-2); }
    .attention { margin-top: 16px; border-color: color-mix(in srgb, var(--warn-dot) 45%, var(--border)); }
    .attention .card-head { background: var(--warn-bg); border-radius: var(--radius) var(--radius) 0 0; }
    .attention .card-head h2 { color: var(--warn); }
    .update { display: flex; align-items: center; gap: 14px; padding: 12px 16px; border-color: var(--accent); background: var(--primary-soft); }
    .update > hangar-icon { color: var(--accent); flex: none; }
    .u-text { display: grid; gap: 2px; flex: 1; min-width: 0; }
    .u-text span { color: var(--text-2); font-size: 13px; }
    .incident { display: flex; align-items: center; gap: 14px; padding: 12px 16px; border-top: 1px solid var(--border); }
    .incident:first-of-type { border-top: 0; }
    .incident > .pill::before { width: 13px; height: 12px; }
    .i-text { flex: 1; display: grid; gap: 2px; min-width: 0; }
    .ref { color: var(--text); font-weight: 600; }
    .i-act { display: flex; gap: 8px; flex: none; }
    .btn-link { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: var(--radius-sm); border: 1px solid var(--border-strong); background: var(--surface-2); color: var(--text); font-weight: 600; font-size: 13px; white-space: nowrap; }
    .btn-link:hover { text-decoration: none; background: var(--surface-hover); }
    .btn-link.primary { background: var(--primary); border-color: var(--primary); color: var(--primary-ink); }
    .btn-link.primary:hover { background: var(--primary-hover); }
    .matrix-card { margin-top: 16px; }
    .list-head { display: flex; align-items: center; gap: 12px; }
    .list-head:not(.card-head) { margin: 4px 0 14px; }
    .tools { display: flex; gap: 10px; align-items: center; margin-left: auto; }
    .search { position: relative; display: flex; align-items: center; }
    .search hangar-icon { position: absolute; left: 10px; color: var(--faint); }
    .search input { padding-left: 32px; width: 240px; height: 32px; font-size: 13px; }
    .badge { font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--warn-dot); color: #15191d; font-weight: 700; }
    .pad { padding: 16px; }
    .empty-card { padding: 40px 24px; display: grid; justify-items: center; gap: 8px; text-align: center; }
    .empty-card p { margin: 0 0 6px; }
    .matrix { width: 100%; border-collapse: collapse; }
    .matrix thead th { text-align: left; font: 600 12px var(--mono); color: var(--muted); padding: 9px 16px; border-bottom: 1px solid var(--border); }
    .matrix thead th:first-child, .matrix thead th.r { font: 600 11.5px var(--sans); letter-spacing: 0.05em; text-transform: uppercase; }
    .matrix thead th.r { text-align: right; }
    .matrix tbody th { text-align: left; font-weight: 400; padding: 10px 16px; white-space: nowrap; }
    .matrix td { padding: 4px 6px; border-left: 1px solid var(--border); vertical-align: middle; }
    .matrix tbody tr { border-top: 1px solid var(--border); }
    .matrix tbody tr.problem { background: color-mix(in srgb, var(--warn-bg) 55%, transparent); }
    .app-name { display: block; color: var(--text); font-weight: 600; }
    .kind { font-size: 12px; color: var(--muted); }
    .cell-link { display: grid; gap: 1px; padding: 6px 10px; border-radius: var(--radius-sm); color: var(--text); border: 1px solid transparent; }
    .cell-link:hover { text-decoration: none; background: var(--surface-hover); border-color: var(--border); }
    .meta { font-size: 12px; color: var(--muted); padding-left: 16px; }
    .meta.warn { color: var(--warn); }
    .meta.bad { color: var(--bad); }
    .none { color: var(--faint); padding: 0 10px; }
    .matrix td.last { color: var(--muted); padding: 4px 16px; white-space: nowrap; }
    .phone-env { display: none; }
    .legend { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 0; padding: 10px 16px; border-top: 1px solid var(--border); }
    .legend .pill { font-size: 12px; font-weight: 500; color: var(--muted); }
    .apps { display: grid; gap: 12px; }
    .app.has-problem { border-color: color-mix(in srgb, var(--warn-dot) 45%, var(--border)); }
    .app-top { display: flex; align-items: center; gap: 12px; padding: 12px 16px; }
    .app-title { display: grid; gap: 1px; min-width: 0; }
    .name { color: var(--text); font-size: 15px; font-weight: 650; }
    .kind-line { font-size: 12.5px; }
    .chips { display: flex; gap: 14px; margin-left: auto; flex-wrap: wrap; justify-content: flex-end; }
    .chips .pill { font: 500 12.5px var(--mono); color: var(--text-2); }
    .manage { margin-left: 8px; }
    .units { border-top: 1px solid var(--border); }
    .unit { display: grid; grid-template-columns: 130px minmax(150px, 1fr) 160px 150px 120px 140px 16px; align-items: center; gap: 12px; padding: 9px 16px 9px 64px; border-top: 1px solid var(--border); color: var(--text); font-size: 13.5px; }
    .unit:first-child { border-top: 0; }
    .unit:hover { background: var(--surface-hover); text-decoration: none; }
    .unit.warn { background: var(--warn-bg); }
    .unit.bad { background: var(--bad-bg); }
    .u-env { display: flex; align-items: center; gap: 7px; }
    .comp { font-weight: 600; color: var(--text-2); }
    .u-domain { color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .u-when { color: var(--muted); }
    .restarts { margin-left: 8px; font-size: 12px; color: var(--warn); }
    .u-res { color: var(--text-2); }
    .u-go { justify-self: end; }
    @media (max-width: 1250px) {
      .strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .strip .cell:nth-child(4) { border-left: 0; }
      .strip .cell:nth-child(n + 4) { border-top: 1px solid var(--border); }
      .unit { grid-template-columns: 120px minmax(140px, 1fr) 150px 140px 110px 16px; padding-left: 16px; }
      .u-when { display: none; }
    }
    @media (max-width: 1000px) { .unit { grid-template-columns: 120px 1fr 150px 140px 16px; } .u-res { display: none; } }
    @media (max-width: 760px) {
      .updated, .refresh-label { display: none; }
      .headline { font-size: 19px; gap: 10px; }
      .strip { grid-template-columns: 1fr 1fr 1fr; }
      .strip .cell { padding: 10px 12px; }
      .strip .cell:nth-child(n + 4) { grid-column: 1 / -1; border-left: 0; }
      .strip .versions { display: none; }
      .v { font-size: 19px; }
      .strip .h:not(.tally):not(.latest) { display: none; }
      .update { flex-wrap: wrap; padding: 12px 14px; }
      .incident { flex-wrap: wrap; padding: 12px 14px; }
      .incident > .pill { align-self: flex-start; margin-top: 3px; }
      .i-text { flex-basis: calc(100% - 40px); }
      .i-act { width: 100%; padding-left: 27px; }
      .btn-link { min-height: 38px; }
      .list-head { flex-wrap: wrap; }
      .tools { flex-direction: column; align-items: stretch; width: 100%; margin: 0; }
      .search input { width: 100%; height: 40px; }
      .matrix, .matrix tbody { display: block; }
      .matrix thead { display: none; }
      .matrix tbody tr { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; padding: 10px 12px; }
      .matrix tbody th { padding: 0; display: flex; align-items: baseline; gap: 8px; }
      .matrix td { display: block; border: 0; padding: 0; grid-column: 1 / -1; }
      .matrix td:has(.none) { display: none; }
      .matrix td.last { grid-column: 2; grid-row: 1; padding: 0; font-size: 12.5px; }
      .cell-link { grid-template-columns: 56px auto 1fr; align-items: center; gap: 10px; padding: 7px 8px; margin: 0 -8px; }
      .phone-env { display: inline-block; justify-self: start; }
      .meta { padding: 0; text-align: right; }
      .legend { padding: 10px 12px; }
      .app-top { flex-wrap: wrap; gap: 8px 12px; padding: 12px 14px; }
      .chips { order: 3; flex-basis: 100%; justify-content: flex-start; margin: 0; }
      .manage { display: none; }
      .unit { grid-template-columns: 1fr auto; grid-template-areas: 'env state' 'dom when'; gap: 4px 10px; padding: 10px 14px; }
      .u-env { grid-area: env; }
      .u-state { grid-area: state; justify-self: end; }
      .u-domain { grid-area: dom; font-size: 13px; }
      .u-when { grid-area: when; display: flex; justify-self: end; font-size: 12.5px; }
      .u-rel, .u-res, .u-go { display: none; }
    }
  `,
})
export class HomePage implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly session = inject(Session);
  /** true en /apps (lista completa), false en Inicio. Viene de los datos de la ruta. */
  readonly list = input(false);
  /** Búsqueda que llega desde la barra superior. */
  readonly q = input<string>();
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
  protected readonly problems = computed(() => this.rows().filter((r) => this.isProblem(r)));
  protected readonly counts = computed(() => {
    const rows = this.rows();
    return {
      online: rows.filter((r) => stateTone(r.unit.state) === 'ok').length,
      paused: rows.filter((r) => stateTone(r.unit.state) === 'idle').length,
      problems: rows.filter((r) => this.isProblem(r)).length,
    };
  });
  protected readonly latest = computed(() => [...this.rows()].sort((a, b) => (b.unit.last_deploy ?? '').localeCompare(a.unit.last_deploy ?? ''))[0]);
  protected readonly groups = computed<Group[]>(() => {
    const q = this.query().trim().toLowerCase();
    const f = this.filter();
    const out: Group[] = [];
    for (const a of this.apps()) {
      const all = this.rows().filter((r) => r.app === a.name);
      const rows = all.filter(
        (r) =>
          (!q || r.app.includes(q) || (r.unit.domain ?? '').includes(q)) &&
          (f === 'all' || (f === 'problems' ? resultTone(r.unit.last_result) !== 'ok' || stateTone(r.unit.state) === 'bad' : stateTone(r.unit.state) === 'idle')),
      );
      if (!rows.length) continue;
      const envs = a.envs
        .map((e) => {
          const bad = e.units.some((u) => resultTone(u.last_result) !== 'ok');
          const paused = e.units.every((u) => stateTone(u.state) === 'idle');
          return { env: e.env, tone: bad ? 'warn' : paused ? '' : 'ok' };
        })
        .sort((x, y) => envOrder(x.env) - envOrder(y.env));
      const type = a.project ? 'project' : all[0]?.unit.type === 'api' ? 'api' : 'static';
      out.push({ name: a.name, project: a.project, type, rows, envs, problems: rows.filter((r) => resultTone(r.unit.last_result) !== 'ok').length });
    }
    return out;
  });
  /** Matriz app × entorno de Inicio: una fila por app (o por componente de un proyecto). */
  protected readonly matrix = computed(() => {
    const q = this.query().trim().toLowerCase();
    const f = this.filter();
    const envs = [...new Set(this.rows().map((r) => r.env))].sort((a, b) => envOrder(a) - envOrder(b));
    const byKey = new Map<string, Row[]>();
    for (const r of this.rows()) {
      const key = r.app + (r.component ? '/' + r.component : '');
      byKey.set(key, [...(byKey.get(key) ?? []), r]);
    }
    const rows: MatrixRow[] = [];
    for (const [key, list] of byKey) {
      const first = list[0]!;
      const match = (r: Row) =>
        (!q || r.app.includes(q) || (r.unit.domain ?? '').includes(q)) &&
        (f === 'all' || (f === 'problems' ? this.isProblem(r) : stateTone(r.unit.state) === 'idle'));
      if (!list.some(match)) continue;
      const cells = envs.map((env) => {
        const r = list.find((x) => x.env === env);
        return r ? this.cell(r) : null;
      });
      const last = list.map((r) => r.unit.last_deploy ?? '').sort().pop() || undefined;
      const type = first.component ? (first.unit.type === 'api' ? 'API del proyecto' : 'Web del proyecto') : first.unit.type === 'api' ? 'API Node' : 'Web estática';
      rows.push({ key, app: first.app, ...(first.component ? { component: first.component } : {}), type, cells, problem: list.some((r) => this.isProblem(r)), ...(last ? { last } : {}) });
    }
    return { envs, rows };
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

  constructor() {
    effect(() => this.query.set(this.q() ?? ''));
  }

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
      { label: 'CPU', value: cpu, hint: `carga ${(s.load[0] ?? 0).toFixed(2)} · ${s.cpus} núcleos` },
      { label: 'RAM', value: s.memory.percent, hint: `${(s.memory.used_mb / 1024).toFixed(1)} de ${(s.memory.total_mb / 1024).toFixed(1)} GB` },
      ...(s.disk ? [{ label: 'Disco', value: s.disk.percent, hint: `${s.disk.used_gb} de ${s.disk.total_gb} GB` }] : []),
    ];
  }

  private isProblem(r: Row): boolean {
    return resultTone(r.unit.last_result) !== 'ok' || stateTone(r.unit.state) === 'bad';
  }

  protected problemTone(r: Row): string {
    return stateTone(r.unit.state) === 'bad' ? 'bad' : resultTone(r.unit.last_result);
  }

  private cell(r: Row): Cell {
    const res = resultTone(r.unit.last_result);
    const st = stateTone(r.unit.state);
    const tone = st === 'bad' ? 'bad' : res !== 'ok' ? res : st;
    const text = st !== 'bad' && res !== 'ok' ? (RESULT_TEXT[r.unit.last_result ?? ''] ?? r.unit.last_result ?? '') : r.unit.state;
    const meta =
      res !== 'ok' && st !== 'bad'
        ? `${r.unit.state} · ${ago(r.unit.last_deploy)}`
        : r.unit.cpu !== undefined
          ? `${r.unit.cpu}% · ${r.unit.memory_mb} MB${r.unit.restarts ? ` · ${r.unit.restarts} reinicios` : ''}`
          : r.unit.last_deploy
            ? ago(r.unit.last_deploy)
            : '';
    return { env: r.env, row: r, tone, text, meta, metaTone: r.unit.restarts && res === 'ok' ? 'warn' : '' };
  }

  newApp(): void {
    void this.router.navigate(['/nueva-app']);
  }

}
