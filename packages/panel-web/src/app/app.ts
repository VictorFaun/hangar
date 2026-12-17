import { Component, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Api, Session } from './api';
import type { SystemInfo } from './types';
import { DialogHost } from './ui/dialogs';
import { Icon } from './ui/icon';
import { ThemeService } from './ui/theme';
import { ToastHost } from './ui/toasts';
import { Viewport } from './ui/viewport';

const ROLE_TEXT = { lector: 'Lector', operador: 'Operador', admin: 'Administrador' } as const;

@Component({
  selector: 'hangar-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon, DialogHost, ToastHost],
  template: `
    @if (session.me(); as me) {
      <header class="appbar">
        <a class="brand" routerLink="/">
          <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fdba74" /><stop offset="1" stop-color="#ea580c" /></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#hg)" /><path d="M6 21 16 9l10 12h-4l-6-7-6 7z" fill="#fff" /><rect x="9" y="22.5" width="14" height="2.5" rx="1" fill="#fff" opacity=".75" /></svg>
          <span>Hangar</span>
        </a>
        <form class="search" [class.open]="searchOpen()" role="search" (submit)="search($event, q.value)">
          <hangar-icon name="search" [size]="17" />
          <input #q type="search" placeholder="Buscar apps o dominios" aria-label="Buscar apps o dominios" (blur)="searchOpen.set(false)" />
        </form>
        <span class="grow"></span>
        <button class="ghost icon-btn m-only" aria-label="Buscar" (click)="openSearch(q)"><hangar-icon name="search" [size]="20" /></button>
        <div class="server" [title]="sys() ? sys()!.versions.os : ''">
          <span class="dot live" [class.ok]="!!sys()"></span>
          <strong>{{ sys()?.hostname ?? 'servidor' }}</strong>
          <span class="faint">{{ sys() ? 'hangar ' + sys()!.versions.hangar : 'conectando…' }}</span>
        </div>
        <button class="ghost icon-btn d-only" (click)="theme.toggle()" [title]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'" [attr.aria-label]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'">
          <hangar-icon [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="19" />
        </button>
        <button class="avatar m-only" (click)="more.set(true)" aria-label="Tu cuenta y más opciones">{{ me.username.slice(0, 1).toUpperCase() }}</button>
        <div class="who d-only">
          <div class="avatar">{{ me.username.slice(0, 1).toUpperCase() }}</div>
          <div class="who-text">
            <strong>{{ me.username }}</strong>
            <span>{{ roleText[me.role] }}</span>
          </div>
          <button class="ghost icon-btn" title="Cerrar sesión" aria-label="Cerrar sesión" (click)="logout()"><hangar-icon name="logout" [size]="18" /></button>
        </div>
      </header>
      <div class="shell">
        <aside class="side">
          <nav>
            <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"><hangar-icon name="home" [size]="20" />Inicio</a>
            <a routerLink="/apps" routerLinkActive="active"><hangar-icon name="grid" [size]="20" />Apps</a>
            <a routerLink="/backups" routerLinkActive="active"><hangar-icon name="db" [size]="20" />Backups</a>
            <a routerLink="/auditoria" routerLinkActive="active"><hangar-icon name="audit" [size]="20" />Auditoría</a>
            @if (session.can('admin')) {
              <a routerLink="/accesos" routerLinkActive="active"><hangar-icon name="users" [size]="20" />Accesos</a>
            }
          </nav>
          @if (session.can('admin')) {
            <a class="new" routerLink="/nueva-app"><hangar-icon name="plus" [size]="18" />Nueva app</a>
          }
          <div class="side-foot">
            <hangar-icon name="shield" [size]="15" />
            <span>Solo en tu red de Tailscale. Cada acción queda en la auditoría.</span>
          </div>
        </aside>
        <main>
          <div class="backdrop" aria-hidden="true"><i class="blob b1"></i><i class="blob b2"></i><i class="blob b3"></i><svg class="arcs" viewBox="0 0 640 360" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M40 360a280 280 0 0 1 560 0" /><path d="M90 360a230 230 0 0 1 460 0" /><path d="M140 360a180 180 0 0 1 360 0" /><path d="M190 360a130 130 0 0 1 260 0" /><path d="M240 360a80 80 0 0 1 160 0" /><path d="M320 80v280M180 140l140 220M460 140 320 360" stroke-dasharray="3 7" /></svg></div>
          <router-outlet />
        </main>
      </div>

      <!-- Celular: barra de navegación inferior y hoja "Más" (D-086). -->
      <nav class="tabbar" aria-label="Secciones">
        <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"><hangar-icon name="home" [size]="22" /><span>Inicio</span></a>
        <a routerLink="/apps" routerLinkActive="active"><hangar-icon name="grid" [size]="22" /><span>Apps</span></a>
        <a routerLink="/backups" routerLinkActive="active"><hangar-icon name="db" [size]="22" /><span>Backups</span></a>
        <button type="button" [class.active]="more() || inMore()" (click)="more.set(true)"><hangar-icon name="menu" [size]="22" /><span>Más</span></button>
      </nav>
      @if (more()) {
        <div class="sheet-back" (click)="more.set(false)">
          <div class="sheet" role="dialog" aria-modal="true" aria-label="Más opciones" (click)="$event.stopPropagation()">
            <span class="grip"></span>
            <div class="me">
              <div class="avatar big">{{ me.username.slice(0, 1).toUpperCase() }}</div>
              <div class="who-text">
                <strong>{{ me.username }}</strong>
                <span>{{ roleText[me.role] }}</span>
              </div>
              <span class="grow"></span>
              <span class="srv"><span class="dot live" [class.ok]="!!sys()"></span>{{ sys()?.hostname ?? 'servidor' }}</span>
            </div>
            <a class="item" routerLink="/auditoria" (click)="more.set(false)"><hangar-icon name="audit" [size]="20" />Auditoría</a>
            @if (session.can('admin')) {
              <a class="item" routerLink="/accesos" (click)="more.set(false)"><hangar-icon name="users" [size]="20" />Accesos</a>
            }
            <button class="item" type="button" (click)="theme.toggle()"><hangar-icon [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="20" />{{ theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro' }}</button>
            <button class="item" type="button" (click)="logout()"><hangar-icon name="logout" [size]="20" />Cerrar sesión</button>
            <p class="note"><hangar-icon name="shield" [size]="14" />En el celular puedes ver todo y operar (reiniciar, pausar, volver a una release, promover, migrar). Crear o editar apps, variables y restaurar bases se hace desde un computador.</p>
          </div>
        </div>
      }
    } @else {
      <router-outlet />
    }
    <hangar-dialogs />
    <hangar-toasts />
  `,
  styles: `
    .appbar { position: sticky; top: 0; z-index: 30; height: 64px; display: flex; align-items: center; gap: 14px; padding: 0 20px 0 22px; background: color-mix(in srgb, var(--surface) 86%, transparent); backdrop-filter: saturate(1.4) blur(12px); border-bottom: 1px solid var(--border); }
    .appbar::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: linear-gradient(90deg, transparent, var(--primary-2) 30%, #fbbf24 60%, transparent); opacity: 0.55; background-size: 200% 100%; animation: sweep 9s linear infinite; }
    @keyframes sweep { from { background-position: 100% 0; } to { background-position: -100% 0; } }
    .brand svg { transition: transform 0.4s var(--ease); }
    .brand:hover svg { transform: rotate(-8deg) scale(1.06); }
    .brand { display: flex; align-items: center; gap: 10px; color: var(--text); font-weight: 760; font-size: 18px; letter-spacing: -0.02em; text-decoration: none; width: 222px; }
    .brand:hover { text-decoration: none; }
    .search { display: flex; align-items: center; gap: 8px; width: min(420px, 34vw); padding: 0 14px; height: 40px; border-radius: 10px; background: var(--bg); border: 1px solid transparent; color: var(--muted); }
    .search:focus-within { border-color: var(--focus); background: var(--surface); }
    .search input { border: 0; background: transparent; box-shadow: none; padding: 0; flex: 1; height: 100%; }
    .search input:focus { box-shadow: none; }
    .grow { flex: 1; }
    .server { display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 10px; background: var(--bg); font-size: 13px; }
    .server .dot.ok { background: var(--ok-dot); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok-dot) 22%, transparent); }
    .icon-btn { padding: 8px; color: var(--muted); border-radius: 10px; }
    .icon-btn:hover { color: var(--text); }
    .who { display: flex; align-items: center; gap: 10px; padding-left: 14px; margin-left: 2px; border-left: 1px solid var(--border); }
    .avatar { width: 36px; height: 36px; border-radius: 50%; background: var(--primary-soft); color: var(--accent-ink); display: grid; place-items: center; font-weight: 760; font-size: 15px; }
    .who-text { display: grid; line-height: 1.25; }
    .who-text strong { font-weight: 650; font-size: 13.5px; }
    .who-text span { font-size: 12px; color: var(--muted); }
    .shell { display: grid; grid-template-columns: 244px 1fr; min-height: calc(100vh - 64px); background: linear-gradient(to right, var(--surface) 243px, var(--border) 243px, var(--border) 244px, transparent 244px); }
    .side { position: sticky; top: 64px; height: calc(100vh - 64px); display: flex; flex-direction: column; gap: 14px; padding: 18px 14px; background: var(--surface); border-right: 1px solid var(--border); }
    nav { display: grid; gap: 4px; }
    nav a { position: relative; display: flex; align-items: center; gap: 14px; color: var(--text-2); padding: 11px 14px; border-radius: 10px; font-weight: 600; font-size: 14.5px; text-decoration: none; transition: background 0.2s, color 0.2s, padding 0.25s var(--ease); }
    nav a::before { content: ''; position: absolute; left: -14px; top: 9px; bottom: 9px; width: 4px; border-radius: 0 4px 4px 0; background: var(--primary); transform: scaleY(0); transition: transform 0.3s var(--ease); }
    nav a.active::before { transform: scaleY(1); }
    nav a:hover { padding-left: 17px; }
    nav a hangar-icon { color: var(--muted); }
    nav a:hover { background: var(--surface-hover); text-decoration: none; }
    nav a.active { background: var(--primary-soft); color: var(--accent-ink); }
    nav a.active hangar-icon { color: var(--accent-ink); }
    .new { box-shadow: 0 8px 20px -8px var(--glow); background: linear-gradient(135deg, var(--primary-2), var(--primary)) !important; transition: transform 0.2s var(--ease), box-shadow 0.2s; display: flex; align-items: center; justify-content: center; gap: 8px; margin: 4px 2px 0; padding: 10px 14px; border-radius: 10px; background: var(--primary); color: var(--primary-ink); font-weight: 650; text-decoration: none; }
    .new:hover { transform: translateY(-1px); box-shadow: 0 12px 26px -8px var(--glow); text-decoration: none; }
    .side-foot { margin-top: auto; display: flex; gap: 8px; align-items: flex-start; font-size: 12px; color: var(--muted); padding: 12px; border-radius: 10px; background: var(--bg); }
    .side-foot hangar-icon { color: var(--accent-ink); margin-top: 2px; }
    main { min-width: 0; position: relative; isolation: isolate; }
    @media (max-width: 1100px) { .server { display: none; } .who .who-text { display: none; } }
    .m-only, .tabbar { display: none; }
    @media (max-width: 760px) {
      .d-only, .side, .server { display: none !important; }
      .m-only { display: inline-flex; }
      .appbar { height: 56px; gap: 6px; padding: 0 12px 0 14px; padding-top: env(safe-area-inset-top); }
      .brand { width: auto; font-size: 17px; }
      .brand svg { width: 28px; height: 28px; }
      .search { display: none; position: absolute; inset: 8px 12px; width: auto; z-index: 2; background: var(--surface); border-color: var(--focus); }
      .search.open { display: flex; }
      button.avatar { border: 0; padding: 0; box-shadow: none; width: 34px; height: 34px; margin-left: 4px; }
      .shell { display: block; min-height: calc(100vh - 56px); background: none; }
      main { padding-bottom: calc(76px + env(safe-area-inset-bottom)); }
      .tabbar { display: grid; grid-template-columns: repeat(4, 1fr); position: fixed; left: 0; right: 0; bottom: 0; z-index: 40; padding: 6px 6px calc(6px + env(safe-area-inset-bottom)); background: color-mix(in srgb, var(--surface) 92%, transparent); backdrop-filter: saturate(1.4) blur(14px); border-top: 1px solid var(--border); }
      .tabbar a, .tabbar button { display: grid; justify-items: center; gap: 3px; padding: 7px 0 5px; border: 0; background: none; box-shadow: none; border-radius: 12px; color: var(--muted); font: inherit; font-size: 11.5px; font-weight: 650; text-decoration: none; }
      .tabbar a::before { content: none; }
      .tabbar a:hover { padding-left: 0; background: none; }
      .tabbar .active { color: var(--accent-ink); background: none; }
      .tabbar .active hangar-icon { background: var(--primary-soft); border-radius: 999px; padding: 3px 16px; margin: -3px 0; }
      .sheet-back { position: fixed; inset: 0; z-index: 70; background: rgba(15, 10, 5, 0.45); display: flex; align-items: flex-end; animation: fade 0.18s ease-out; }
      .sheet { width: 100%; background: var(--surface); border-radius: 20px 20px 0 0; padding: 8px 14px calc(16px + env(safe-area-inset-bottom)); display: grid; gap: 4px; animation: up 0.24s var(--ease); }
      .grip { justify-self: center; width: 40px; height: 4px; border-radius: 4px; background: var(--border-strong); margin: 4px 0 10px; }
      .me { display: flex; align-items: center; gap: 12px; padding: 4px 6px 12px; border-bottom: 1px solid var(--border); margin-bottom: 6px; }
      .avatar.big { width: 44px; height: 44px; font-size: 18px; }
      .srv { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); }
      .srv .dot.ok { background: var(--ok-dot); }
      .item { display: flex; align-items: center; justify-content: flex-start; gap: 14px; padding: 14px 10px; border: 0; border-radius: 12px; background: none; box-shadow: none; color: var(--text); font: inherit; font-weight: 600; font-size: 15.5px; text-decoration: none; }
      .item hangar-icon { color: var(--muted); }
      .item:active { background: var(--surface-hover); }
      .note { display: flex; gap: 8px; margin: 8px 4px 0; padding: 12px; border-radius: 12px; background: var(--bg); color: var(--muted); font-size: 12.5px; line-height: 1.45; }
      .note hangar-icon { color: var(--accent-ink); flex: none; margin-top: 2px; }
      @keyframes up { from { transform: translateY(100%); } }
    }
  `,
})
export class App {
  protected readonly session = inject(Session);
  protected readonly theme = inject(ThemeService);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly roleText = ROLE_TEXT;
  protected readonly sys = signal<SystemInfo | null>(null);
  protected readonly viewport = inject(Viewport);
  /** Hoja "Más" del celular. */
  protected readonly more = signal(false);
  protected readonly searchOpen = signal(false);
  /** La ruta actual está dentro de "Más" (Auditoría, Accesos). */
  protected readonly inMore = signal(false);

  constructor() {
    // Ficha del servidor de la barra lateral: se carga al ingresar.
    effect(() => {
      if (this.session.me() && !this.sys()) this.api.system().then((s) => this.sys.set(s), () => undefined);
    });
    this.router.events.subscribe((e) => {
      if (!(e instanceof NavigationEnd)) return;
      this.more.set(false);
      this.searchOpen.set(false);
      this.inMore.set(/^\/(auditoria|accesos)/.test(e.urlAfterRedirects));
    });
  }

  openSearch(input: HTMLInputElement): void {
    this.searchOpen.set(true);
    setTimeout(() => input.focus());
  }

  search(ev: Event, q: string): void {
    ev.preventDefault();
    this.searchOpen.set(false);
    void this.router.navigate(['/apps'], { queryParams: { q: q.trim() || null } });
  }

  async logout(): Promise<void> {
    this.more.set(false);
    await this.api.logout();
    this.sys.set(null);
    await this.router.navigate(['/login']);
  }
}
