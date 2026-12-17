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

/** Inicio (resumen del servidor y apps) y Apps (la lista completa con búsqueda). */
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
          <h1>Inicio</h1>
          <div class="sub">El estado de tu servidor y de tus apps</div>
        }
      </div>
      <span class="updated faint">{{ updatedText() }}</span>
      <button class="refresh" (click)="load()" [disabled]="loading()" aria-label="Actualizar">
        @if (loading()) {
          <span class="spinner"></span>
        } @else {
          <hangar-icon name="refresh" />
        }
        <span class="refresh-label">Actualizar</span>
      </button>
      @if (session.can('admin') && list()) {
        <button class="primary desk" (click)="newApp()"><hangar-icon name="plus" />Nueva app</button>
      }
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      @if (!list()) {
        <section class="hero" [class.attention]="counts().problems > 0">
          <div class="hero-pattern" aria-hidden="true"></div>
          <div class="hero-text">
            <span class="hello">Hola, {{ session.me()?.username }}</span>
            <h2>
              @if (counts().problems > 0) {
                {{ counts().problems }} {{ counts().problems === 1 ? 'entorno necesita' : 'entornos necesitan' }} atención
              } @else if (rows().length) {
                Todo funciona bien
              } @else {
                Tu servidor está listo
              }
            </h2>
            <p>
              @if (sys(); as s) {
                {{ s.hostname }} · {{ s.versions.os ?? 'Linux' }} · encendido hace {{ uptime(s.uptime_s) }}
              } @else {
                Conectando con el servidor…
              }
            </p>
            <div class="hero-chips">
              <span><strong class="num">{{ apps().length }}</strong> apps</span>
              <span><i class="dot ok live"></i><strong class="num">{{ counts().online }}</strong> en línea</span>
              @if (latest(); as l) {
                <span>último deploy {{ ago(l.unit.last_deploy) }}</span>
              }
              @if (session.can('admin')) {
                <button class="hero-btn desk" (click)="newApp()"><hangar-icon name="plus" />Nueva app</button>
              }
            </div>
          </div>
          <svg class="hero-art" viewBox="0 0 300 190" fill="none" aria-hidden="true">
            <ellipse cx="150" cy="176" rx="132" ry="10" fill="#000" opacity=".12" />
            <path d="M30 172V100a120 70 0 0 1 240 0v72z" fill="#fff" opacity=".95" />
            <path d="M30 100a120 70 0 0 1 240 0" stroke="#fed7aa" stroke-width="6" />
            <path d="M66 172v-58h168v58" fill="#ffedd5" />
            <path d="M66 126h168M66 140h168M66 154h168" stroke="#fdba74" stroke-width="2" opacity=".6" />
            <g class="plane"><path d="M118 104h64l14 8-14 8h-64l-10-8z" fill="#ea580c" /><path d="M146 104l-14-18h10l22 18zM146 120l-14 18h10l22-18z" fill="#c2410c" /><path d="M110 112l-12-10h7l12 10z" fill="#c2410c" /><circle cx="186" cy="112" r="2.4" fill="#fff" /></g>
            <g class="spark s1"><path d="M262 30v14M255 37h14" stroke="#fff" stroke-width="3" stroke-linecap="round" /></g>
            <g class="spark s2"><path d="M40 46v10M35 51h10" stroke="#fff" stroke-width="2.5" stroke-linecap="round" /></g>
            <circle class="spark s3" cx="226" cy="64" r="3.5" fill="#fff" />
          </svg>
        </section>

        <div class="summary stagger">
          <div class="card lift stat server">
            <div class="stat-head"><span class="stat-ic brandic"><hangar-icon name="server" [size]="18" /></span><h2>Servidor</h2></div>
            @if (sys(); as s) {
              <div class="meters">
                @for (m of meters(s); track m.label) {
                  <div class="meter">
                    <div class="m-top"><span>{{ m.label }}</span><strong class="num">{{ m.value }}%</strong></div>
                    <div class="bar"><i [style.width.%]="m.value" [class]="level(m.value)"></i></div>
                    <span class="m-hint num">{{ m.hint }}</span>
                  </div>
                }
              </div>
            } @else {
              <div class="skeleton" style="height: 74px"></div>
            }
          </div>

          <div class="card lift stat">
            <div class="stat-head"><span class="stat-ic green"><hangar-icon name="layers" [size]="18" /></span><h2>Entornos</h2></div>
            <span class="big num">{{ rows().length }}<small> en {{ apps().length }} apps</small></span>
            <div class="counts">
              <span><i class="dot ok"></i>{{ counts().online }} activos</span>
              <span><i class="dot"></i>{{ counts().paused }} en pausa</span>
              <span [class.warn-text]="counts().problems > 0"><i class="dot" [class.warn]="counts().problems > 0"></i>{{ counts().problems }} con problemas</span>
            </div>
          </div>

          <div class="card lift stat">
            <div class="stat-head"><span class="stat-ic orange"><hangar-icon name="rocket" [size]="18" /></span><h2>Último deploy</h2></div>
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

          <div class="card lift stat versions-card">
            <div class="stat-head"><span class="stat-ic blue"><hangar-icon name="cpu" [size]="18" /></span><h2>Versiones</h2></div>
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
      }

      <div class="list-head">
        @if (!list()) {
          <h2>Tus apps</h2>
        }
        <div class="tools">
          <div class="search">
            <hangar-icon name="search" [size]="16" />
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
        <div class="card pad"><div class="skeleton" style="height: 220px"></div></div>
      } @else if (groups().length === 0) {
        <div class="card empty-card">
          @if (apps().length === 0) {
            <span class="thumb lg"><hangar-icon name="rocket" [size]="24" /></span>
            <h2>Todavía no hay apps</h2>
            <p class="muted">Crea la primera con el asistente: registra los dominios, la base y el certificado.</p>
            @if (session.can('admin')) {
              <button class="primary desk" (click)="newApp()"><hangar-icon name="plus" />Nueva app</button>
            }
          } @else {
            <p class="muted">Nada coincide con la búsqueda o el filtro.</p>
          }
        </div>
      } @else {
        <div class="apps stagger">
          @for (g of groups(); track g.name) {
            <article class="card lift app" [class.has-problem]="g.problems > 0">
              <div class="app-top" (click)="openApp(g.name)">
                <span class="thumb {{ g.type }}">{{ g.name.slice(0, 1).toUpperCase() }}</span>
                <div class="app-title">
                  <div class="name-line">
                    <a [routerLink]="['/apps', g.name]" (click)="$event.stopPropagation()">{{ g.name }}</a>
                    @if (g.project) {
                      <span class="tag project">proyecto</span>
                    }
                  </div>
                  <span class="muted kind-line">{{ g.type === 'project' ? 'Web + API' : g.type === 'api' ? 'API Node' : 'Web estática' }} · {{ g.rows.length }} {{ g.rows.length === 1 ? 'entorno' : 'entornos' }}</span>
                </div>
                <div class="chips">
                  @for (e of g.envs; track e.env) {
                    <span class="chip"><span class="dot {{ e.tone }}"></span>{{ e.env }}</span>
                  }
                </div>
                <button class="secondary manage" (click)="openApp(g.name); $event.stopPropagation()">Administrar</button>
              </div>
              <div class="units">
                @for (r of g.rows; track r.unit.ref) {
                  <div class="unit" [class.warn]="resultTone(r.unit.last_result) === 'warn'" [class.bad]="resultTone(r.unit.last_result) === 'bad'" (click)="open(r)" role="link" tabindex="0" (keydown.enter)="open(r)">
                    <span class="u-env">
                      <span class="tag env-{{ r.env }}">{{ r.env }}</span>
                      @if (r.component) {
                        <span class="comp">{{ r.component }}</span>
                      }
                    </span>
                    <span class="u-domain">
                      <hangar-icon [name]="r.unit.type === 'api' ? 'code' : 'globe'" [size]="15" class="faint" />
                      {{ r.unit.domain }}
                    </span>
                    <span class="u-rel nowrap">
                      @if (r.unit.release) {
                        <span class="mono">{{ rel(r.unit.release).sha }}</span><span class="faint"> {{ rel(r.unit.release).date }}</span>
                      } @else {
                        <span class="faint">sin release</span>
                      }
                    </span>
                    <span class="u-state nowrap">
                      <span class="pill {{ stateTone(r.unit.state) }}">{{ r.unit.state }}</span>
                      @if (r.unit.restarts) {
                        <span class="restarts" title="Reinicios de PM2">↻ {{ r.unit.restarts }}</span>
                      }
                    </span>
                    <span class="u-res nowrap num">
                      @if (r.unit.cpu !== undefined) {
                        <span class="mini"><i [style.width.%]="r.unit.cpu"></i></span>{{ r.unit.cpu }}% <span class="faint">· {{ r.unit.memory_mb }} MB</span>
                      }
                    </span>
                    <span class="u-when nowrap" [title]="when(r.unit.last_deploy)">
                      @if (r.unit.last_deploy) {
                        {{ ago(r.unit.last_deploy) }}
                      }
                      @if (r.unit.last_result && r.unit.last_result !== 'ok') {
                        <span class="pill plain {{ resultTone(r.unit.last_result) }}">{{ resultText[r.unit.last_result] ?? r.unit.last_result }}</span>
                      }
                    </span>
                    <hangar-icon name="chevron" [size]="16" class="faint u-go" />
                  </div>
                }
              </div>
            </article>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .updated { font-size: 12.5px; }
    .hero { position: relative; overflow: hidden; isolation: isolate; display: flex; align-items: center; gap: 24px; min-height: 196px; padding: 28px 32px; margin-bottom: 18px; border-radius: 20px; color: #fff; background: linear-gradient(120deg, #ff8f3f 0%, #f26b1d 38%, #d9480f 100%); box-shadow: 0 20px 44px -22px rgba(217, 72, 15, 0.75); }
    .hero.attention { background: linear-gradient(120deg, #ffa53f 0%, #f2851d 40%, #c2410c 100%); }
    .hero-pattern { position: absolute; inset: 0; z-index: -1; background: radial-gradient(circle at 1px 1px, rgba(255, 255, 255, 0.25) 1.2px, transparent 0) 0 0 / 20px 20px, radial-gradient(420px 260px at 85% 120%, rgba(255, 220, 120, 0.55), transparent 70%), radial-gradient(360px 220px at 0% -10%, rgba(255, 255, 255, 0.28), transparent 70%); mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.55), #000); }
    .hero-pattern::after { content: ''; position: absolute; inset: -40%; background: conic-gradient(from 0deg, transparent 0 70%, rgba(255, 255, 255, 0.18) 80%, transparent 90%); animation: spin 18s linear infinite; }
    @keyframes spin { to { transform: rotate(1turn); } }
    .hero-text { flex: 1; min-width: 0; display: grid; gap: 6px; }
    .hello { font-size: 13px; font-weight: 650; letter-spacing: 0.02em; text-transform: uppercase; opacity: 0.85; }
    .hero h2 { color: #fff; font-size: 30px; font-weight: 760; letter-spacing: -0.025em; line-height: 1.15; margin: 0; }
    .hero p { margin: 0; color: #ffe8d8; font-size: 14px; }
    .hero-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .hero-chips span { display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; border-radius: 999px; background: rgba(255, 255, 255, 0.18); backdrop-filter: blur(6px); font-size: 13px; color: #fff; border: 1px solid rgba(255, 255, 255, 0.22); }
    .hero-chips strong { font-weight: 760; }
    .hero-art { width: 300px; height: 190px; flex: none; margin: -10px 0 -24px; filter: drop-shadow(0 14px 18px rgba(120, 30, 0, 0.25)); }
    .hero-art .plane { animation: hover 5s ease-in-out infinite; }
    .hero-art .spark { transform-box: fill-box; transform-origin: center; animation: twinkle 3s ease-in-out infinite; }
    .hero-art .s2 { animation-delay: -1s; }
    .hero-art .s3 { animation-delay: -2s; }
    @keyframes hover { 0%, 100% { transform: translate(0, 0); } 50% { transform: translate(6px, -5px); } }
    @keyframes twinkle { 0%, 100% { opacity: 0.25; transform: scale(0.7); } 50% { opacity: 1; transform: scale(1.1); } }
    .hero-btn { margin-left: 4px; padding: 6px 14px; border-radius: 999px; background: #fff; color: #c2410c; border: 0; box-shadow: 0 8px 20px -8px rgba(80, 20, 0, 0.5); }
    .hero-btn:hover { background: #fff7f0; color: #9a3412; }
    @media (max-width: 1100px) { .hero-art { display: none; } }
    .summary { display: grid; grid-template-columns: 1.4fr 1fr 1fr 0.9fr; gap: 16px; margin-bottom: 18px; }
    .stat { padding: 18px 20px; display: grid; gap: 10px; align-content: start; }
    .stat-head { display: flex; align-items: center; gap: 10px; margin-bottom: 2px; }
    .stat-ic { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; }
    .stat-ic.brandic { background: var(--primary-soft); color: var(--accent-ink); }
    .stat-ic { transition: transform 0.3s var(--ease); }
    .stat:hover .stat-ic { transform: rotate(-8deg) scale(1.08); }
    .stat-ic.green { background: var(--ok-bg); color: var(--ok); }
    .stat-ic.orange { background: var(--warn-bg); color: var(--warn); }
    .stat-ic.blue { background: var(--env-qa-bg); color: var(--env-qa); }
    .meters { display: grid; gap: 10px; }
    .m-top { display: flex; justify-content: space-between; font-size: 13px; color: var(--text-2); font-weight: 600; margin-bottom: 4px; }
    .m-hint { font-size: 11.5px; color: var(--faint); }
    .bar { height: 7px; background: var(--idle-bg); border-radius: 4px; overflow: hidden; }
    .bar i { display: block; height: 100%; background: linear-gradient(90deg, var(--primary-2), var(--primary)); border-radius: 4px; transform-origin: left; animation: grow 0.9s var(--ease) both 0.15s; }
    .bar i.mid { background: var(--warn-dot); }
    .bar i.high { background: var(--bad-dot); }
    .big { font-size: 28px; font-weight: 740; letter-spacing: -0.02em; line-height: 1.1; }
    .big small { font-size: 13.5px; font-weight: 520; color: var(--muted); letter-spacing: 0; }
    .counts { display: grid; gap: 4px; font-size: 13px; color: var(--text-2); }
    .counts span { display: flex; align-items: center; gap: 8px; }
    .warn-text { color: var(--warn) !important; font-weight: 650; }
    .latest { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--text-2); }
    .latest:hover { text-decoration: none; color: var(--text); }
    .versions { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; }
    .versions dt { color: var(--muted); font-size: 13px; }
    .versions dd { margin: 0; text-align: right; }
    .problem { margin-bottom: 10px; align-items: center; }
    .problem > div { flex: 1; }
    .go { display: inline-flex; align-items: center; gap: 2px; font-weight: 650; white-space: nowrap; }
    .list-head { display: flex; align-items: center; gap: 12px; margin: 26px 0 14px; }
    .list-head h2 { font-size: 18px; flex: 1; }
    .tools { display: flex; gap: 10px; align-items: center; margin-left: auto; }
    .search { position: relative; display: flex; align-items: center; }
    .search hangar-icon { position: absolute; left: 12px; color: var(--faint); }
    .search input { padding-left: 36px; width: 260px; height: 40px; border-radius: 10px; }
    .segmented button { height: 30px; }
    .badge { font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--warn-dot); color: #fff; font-weight: 700; }
    .pad { padding: 16px; }
    .empty-card { padding: 48px 24px; display: grid; justify-items: center; gap: 10px; text-align: center; }
    .empty-card p { margin: 0 0 6px; }
    .apps { display: grid; gap: 14px; }
    .app { overflow: hidden; transition: box-shadow 0.15s; }
    .app:hover { box-shadow: var(--shadow-md); }
    .app.has-problem { box-shadow: inset 3px 0 0 var(--warn-dot), var(--shadow-sm); }
    .app-top { display: flex; align-items: center; gap: 14px; padding: 16px 20px; cursor: pointer; }
    .app-title { display: grid; gap: 2px; min-width: 0; }
    .name-line { display: flex; align-items: center; gap: 8px; }
    .name-line a { color: var(--text); font-size: 16px; font-weight: 720; letter-spacing: -0.01em; }
    .kind-line { font-size: 13px; }
    .chips { display: flex; gap: 6px; margin-left: auto; flex-wrap: wrap; justify-content: flex-end; }
    .chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: var(--bg); font-size: 12.5px; font-weight: 600; color: var(--text-2); }
    .manage { margin-left: 6px; }
    .units { border-top: 1px solid var(--border); }
    .unit { display: grid; grid-template-columns: 150px minmax(180px, 1.4fr) 170px 150px 150px minmax(120px, 1fr) 20px; align-items: center; gap: 12px; padding: 11px 20px 11px 78px; border-bottom: 1px solid var(--border); cursor: pointer; font-size: 13.5px; }
    .unit:last-child { border-bottom: 0; }
    .unit:hover { background: var(--surface-hover); }
    .unit.warn { background: color-mix(in srgb, var(--warn-bg) 60%, transparent); }
    .unit.bad { background: color-mix(in srgb, var(--bad-bg) 60%, transparent); }
    .u-env { display: flex; align-items: center; gap: 7px; }
    .comp { font-weight: 650; color: var(--text-2); }
    .u-domain { display: flex; align-items: center; gap: 8px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .u-when { display: flex; align-items: center; gap: 8px; }
    .restarts { margin-left: 6px; font-size: 12px; color: var(--warn); font-weight: 650; }
    .mini { width: 34px; height: 5px; border-radius: 3px; background: var(--idle-bg); overflow: hidden; display: inline-block; margin-right: 7px; vertical-align: middle; }
    .mini i { display: block; height: 100%; background: var(--primary); min-width: 2px; }
    .u-go { justify-self: end; }
    @media (max-width: 1250px) { .summary { grid-template-columns: 1fr 1fr; } .unit { grid-template-columns: 140px 1fr 150px 130px 20px; padding-left: 20px; } .u-res, .u-when { display: none; } }
    @media (max-width: 760px) {
      .updated, .refresh-label { display: none; }
      .refresh { padding: 8px 10px; }
      .hero { min-height: 0; padding: 20px 20px 18px; border-radius: 18px; margin-bottom: 12px; }
      .hero h2 { font-size: 22px; }
      .hero p { font-size: 12.5px; }
      .hero-chips { gap: 6px; margin-top: 6px; }
      .hero-chips span { padding: 5px 10px; font-size: 12px; }
      .summary { grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; }
      .summary .server { grid-column: 1 / -1; }
      .summary .server .meters { grid-template-columns: repeat(3, 1fr); gap: 12px; }
      .versions-card { display: none; }
      .stat { padding: 14px 16px; gap: 8px; }
      .big { font-size: 22px; }
      .latest { flex-wrap: wrap; }
      .latest .mono { overflow-wrap: anywhere; font-size: 12px; }
      .problem { flex-wrap: wrap; }
      .list-head { flex-wrap: wrap; margin: 18px 0 10px; }
      .tools { flex-direction: column; align-items: stretch; width: 100%; margin: 0; }
      .search input { width: 100%; }
      .apps { gap: 10px; }
      .app-top { flex-wrap: wrap; gap: 10px 12px; padding: 14px 16px; }
      .chips { order: 3; flex-basis: 100%; justify-content: flex-start; margin: 0; }
      .manage { display: none; }
      .unit { grid-template-columns: 1fr auto; grid-template-areas: 'env state' 'dom when'; gap: 4px 10px; padding: 11px 16px; }
      .u-env { grid-area: env; }
      .u-state { grid-area: state; justify-self: end; }
      .u-domain { grid-area: dom; font-size: 13px; }
      .u-when { grid-area: when; display: flex; justify-self: end; font-size: 12.5px; color: var(--muted); }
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
      { label: 'CPU', value: cpu, hint: `carga ${s.load.map((n) => n.toFixed(2)).join(' · ')} · ${s.cpus} núcleos` },
      { label: 'RAM', value: s.memory.percent, hint: `${(s.memory.used_mb / 1024).toFixed(1)} de ${(s.memory.total_mb / 1024).toFixed(1)} GB` },
      ...(s.disk ? [{ label: 'Disco', value: s.disk.percent, hint: `${s.disk.used_gb} de ${s.disk.total_gb} GB` }] : []),
    ];
  }

  level(p: number): string {
    return p >= 90 ? 'high' : p >= 75 ? 'mid' : '';
  }

  newApp(): void {
    void this.router.navigate(['/nueva-app']);
  }

  openApp(app: string): void {
    void this.router.navigate(['/apps', app]);
  }

  open(r: Row): void {
    void this.router.navigate(['/apps', r.app], { queryParams: { env: r.env, unit: r.component } });
  }
}
