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
      <!-- Celular: barra superior con marca, búsqueda y cuenta (D-086). -->
      <header class="appbar">
        <a class="brand" routerLink="/" aria-label="Hangar, inicio">
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M2.5 20.5V10L12 4l9.5 6v10.5" /><path d="M6.5 20.5v-7h11v7M6.5 17h11" /></svg>
          <span>Hangar</span>
        </a>
        <span class="grow"></span>
        <button class="ghost icon-btn" aria-label="Buscar" (click)="openSearch()"><hangar-icon name="search" [size]="20" /></button>
        <button class="avatar" (click)="more.set(true)" aria-label="Tu cuenta y más opciones">{{ me.username.slice(0, 1).toUpperCase() }}</button>
      </header>

      <div class="shell">
        <aside class="rail" aria-label="Navegación">
          <a class="brand" routerLink="/" aria-label="Hangar, inicio">
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M2.5 20.5V10L12 4l9.5 6v10.5" /><path d="M6.5 20.5v-7h11v7M6.5 17h11" /></svg>
            <span>Hangar</span>
          </a>
          <form class="search" [class.open]="searchOpen()" role="search" (submit)="search($event, q.value)">
            <hangar-icon name="search" [size]="15" />
            <input #q type="search" placeholder="Buscar" aria-label="Buscar apps o dominios" aria-keyshortcuts="/" (blur)="searchOpen.set(false)" (keydown.escape)="q.blur()" />
            <kbd aria-hidden="true">/</kbd>
          </form>
          <nav>
            <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }" aria-keyshortcuts="g i"><hangar-icon name="home" [size]="17" />Inicio</a>
            <a routerLink="/apps" routerLinkActive="active" aria-keyshortcuts="g a"><hangar-icon name="grid" [size]="17" />Apps</a>
            <a routerLink="/backups" routerLinkActive="active" aria-keyshortcuts="g b"><hangar-icon name="db" [size]="17" />Backups</a>
            <a routerLink="/estado" routerLinkActive="active" aria-keyshortcuts="g e"><hangar-icon name="monitor" [size]="17" />Estado</a>
            <a routerLink="/seguridad" routerLinkActive="active" aria-keyshortcuts="g s"><hangar-icon name="shield" [size]="17" />Seguridad</a>
            <a routerLink="/auditoria" routerLinkActive="active" aria-keyshortcuts="g u"><hangar-icon name="audit" [size]="17" />Auditoría</a>
            @if (session.can('admin')) {
              <a routerLink="/servidor" routerLinkActive="active"
                ><hangar-icon name="server" [size]="17" />Servidor
                @if (sys()?.update) {
                  <span class="new-dot" [title]="'Versión nueva de hangar: ' + sys()!.update!.latest" aria-label="hay una versión nueva"></span>
                }
              </a>
              <a routerLink="/usuarios" routerLinkActive="active"><hangar-icon name="users" [size]="17" />Usuarios</a>
              <a routerLink="/accesos" routerLinkActive="active"><hangar-icon name="lock" [size]="17" />Accesos</a>
            }
          </nav>
          @if (session.can('admin')) {
            <a class="new" routerLink="/nueva-app"><hangar-icon name="plus" [size]="16" />Nueva app</a>
          }
          <div class="rail-foot">
            <div class="server" [title]="sys() ? sys()!.versions.os : ''">
              <span class="pill" [class.ok]="!!sys()">{{ sys()?.hostname ?? 'conectando…' }}</span>
              <span class="mono faint">{{ sys() ? 'v' + sys()!.versions.hangar : '' }}</span>
            </div>
            <div class="who">
              <div class="avatar">{{ me.username.slice(0, 1).toUpperCase() }}</div>
              <div class="who-text">
                <strong>{{ me.username }}</strong>
                <span>{{ roleText[me.role] }}</span>
              </div>
              <button class="ghost icon-btn" (click)="theme.toggle()" [title]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'" [attr.aria-label]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'">
                <hangar-icon [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="16" />
              </button>
              <button class="ghost icon-btn" title="Cerrar sesión" aria-label="Cerrar sesión" (click)="logout()"><hangar-icon name="logout" [size]="16" /></button>
            </div>
            <p class="keys" title="g y luego i, a, b, e o u: Inicio, Apps, Backups, Estado, Auditoría"><kbd>/</kbd> buscar · <kbd>g</kbd> <kbd>a</kbd> ir a apps</p>
          </div>
        </aside>
        <main>
          <router-outlet />
        </main>
      </div>

      <!-- Celular: barra de navegación inferior y hoja "Más" (D-086). -->
      <nav class="tabbar" aria-label="Secciones">
        <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"><hangar-icon name="home" [size]="21" /><span>Inicio</span></a>
        <a routerLink="/apps" routerLinkActive="active"><hangar-icon name="grid" [size]="21" /><span>Apps</span></a>
        <a routerLink="/backups" routerLinkActive="active"><hangar-icon name="db" [size]="21" /><span>Backups</span></a>
        <button type="button" [class.active]="more() || inMore()" (click)="more.set(true)"><hangar-icon name="menu" [size]="21" /><span>Más</span></button>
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
              <span class="pill" [class.ok]="!!sys()">{{ sys()?.hostname ?? 'servidor' }}</span>
            </div>
            <a class="item" routerLink="/estado" (click)="more.set(false)"><hangar-icon name="monitor" [size]="20" />Estado</a>
            <a class="item" routerLink="/seguridad" (click)="more.set(false)"><hangar-icon name="shield" [size]="20" />Seguridad</a>
            <a class="item" routerLink="/auditoria" (click)="more.set(false)"><hangar-icon name="audit" [size]="20" />Auditoría</a>
            @if (session.can('admin')) {
              <a class="item" routerLink="/servidor" (click)="more.set(false)"
                ><hangar-icon name="server" [size]="20" />Servidor
                @if (sys()?.update) {
                  <span class="new-dot" aria-label="hay una versión nueva"></span>
                }
              </a>
              <a class="item" routerLink="/usuarios" (click)="more.set(false)"><hangar-icon name="users" [size]="20" />Usuarios</a>
              <a class="item" routerLink="/accesos" (click)="more.set(false)"><hangar-icon name="lock" [size]="20" />Accesos</a>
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
  host: { '(document:keydown)': 'onKey($event)', '(document:hangar-system)': 'reloadSystem()' },
  styles: `
    .shell { display: grid; grid-template-columns: 232px minmax(0, 1fr); min-height: 100vh; background: linear-gradient(to right, var(--rail) 231px, var(--border) 231px 232px, transparent 232px); }
    .rail { position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; gap: 14px; padding: 16px 12px 12px; background: var(--rail); border-right: 1px solid var(--border); }
    .brand { display: flex; align-items: center; gap: 10px; padding: 2px 8px; color: var(--text); font-weight: 650; font-size: 16px; letter-spacing: -0.01em; text-decoration: none; }
    .brand:hover { text-decoration: none; }
    .search { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 6px 0 10px; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg); color: var(--faint); }
    .search:focus-within { border-color: var(--focus); box-shadow: 0 0 0 3px var(--primary-soft-2); }
    .search input { border: 0; background: transparent; padding: 0; flex: 1; height: 100%; font-size: 13px; box-shadow: none !important; }
    .search kbd { flex: none; }
    .search:focus-within kbd { display: none; }
    nav { display: grid; gap: 1px; }
    nav a { display: flex; align-items: center; gap: 11px; padding: 7px 10px; border-radius: var(--radius-sm); color: var(--text-2); font-weight: 560; text-decoration: none; border: 1px solid transparent; }
    nav a hangar-icon { color: var(--faint); }
    nav a:hover { background: var(--surface-hover); text-decoration: none; }
    nav a.active { background: var(--surface); border-color: var(--border); color: var(--text); }
    nav a.active hangar-icon { color: var(--accent); }
    .new-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); margin-left: auto; flex: none; }
    .new { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: var(--radius-sm); border: 1px dashed var(--border-strong); color: var(--text-2); font-weight: 560; text-decoration: none; }
    .new:hover { border-style: solid; border-color: var(--primary); color: var(--text); text-decoration: none; }
    .rail-foot { margin-top: auto; display: grid; gap: 10px; padding-top: 12px; border-top: 1px solid var(--border); }
    .server { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 8px; font-size: 13px; }
    .server .pill { color: var(--text-2); }
    .who { display: flex; align-items: center; gap: 8px; padding: 0 2px 0 8px; }
    .avatar { width: 28px; height: 28px; border-radius: 50%; border: 1px solid var(--border-strong); background: var(--surface-2); color: var(--text-2); display: grid; place-items: center; font-weight: 650; font-size: 12.5px; flex: none; padding: 0; }
    .who-text { display: grid; line-height: 1.25; flex: 1; min-width: 0; }
    .who-text strong { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; }
    .who-text span { font-size: 12px; color: var(--muted); }
    .icon-btn { padding: 6px; color: var(--muted); }
    .icon-btn:hover { color: var(--text); }
    .keys { margin: 0; padding: 0 8px; font-size: 11.5px; color: var(--faint); line-height: 1.9; }
    main { min-width: 0; }
    .grow { flex: 1; }
    .appbar, .tabbar { display: none; }
    @media (max-width: 760px) {
      .shell { display: block; min-height: calc(100vh - 52px); background: none; }
      .rail { display: contents; }
      .rail > :not(.search) { display: none; }
      .search { display: none; position: fixed; top: 8px; left: 10px; right: 10px; height: 38px; z-index: 35; background: var(--surface); border-color: var(--focus); }
      .search.open { display: flex; }
      .search kbd { display: none; }
      .appbar { position: sticky; top: 0; z-index: 30; display: flex; align-items: center; gap: 6px; height: 52px; padding: 0 10px 0 12px; padding-top: env(safe-area-inset-top); background: var(--rail); border-bottom: 1px solid var(--border); }
      .appbar .brand { padding: 0; }
      .appbar .avatar { width: 32px; height: 32px; margin-left: 4px; min-height: 0; }
      main { padding-bottom: calc(72px + env(safe-area-inset-bottom)); }
      .tabbar { display: grid; grid-template-columns: repeat(4, 1fr); position: fixed; left: 0; right: 0; bottom: 0; z-index: 40; padding: 4px 6px calc(4px + env(safe-area-inset-bottom)); background: var(--rail); border-top: 1px solid var(--border); }
      .tabbar a, .tabbar button { display: grid; justify-items: center; gap: 2px; padding: 7px 0 5px; border: 0; background: none; border-radius: var(--radius-sm); color: var(--muted); font: inherit; font-size: 11.5px; font-weight: 600; text-decoration: none; min-height: 0; }
      .tabbar a:hover, .tabbar a.active { background: none; border-color: transparent; }
      .tabbar .active { color: var(--text); }
      .tabbar .active hangar-icon { color: var(--accent); }
      .sheet-back { position: fixed; inset: 0; z-index: 70; background: var(--overlay); display: flex; align-items: flex-end; animation: fade 0.16s ease-out; }
      .sheet { width: 100%; background: var(--surface); border-top: 1px solid var(--border-strong); border-radius: 12px 12px 0 0; padding: 6px 12px calc(14px + env(safe-area-inset-bottom)); display: grid; gap: 2px; animation: up 0.26s var(--ease); }
      .grip { justify-self: center; width: 36px; height: 4px; border-radius: 4px; background: var(--border-strong); margin: 4px 0 10px; }
      .me { display: flex; align-items: center; gap: 12px; padding: 4px 6px 12px; border-bottom: 1px solid var(--border); margin-bottom: 6px; }
      .avatar.big { width: 40px; height: 40px; font-size: 16px; }
      .item { display: flex; align-items: center; justify-content: flex-start; gap: 14px; padding: 13px 10px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--text); font: inherit; font-weight: 560; font-size: 15px; text-decoration: none; }
      .item hangar-icon { color: var(--muted); }
      .item:active { background: var(--surface-hover); }
      .note { display: flex; gap: 8px; margin: 8px 4px 0; padding: 12px; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); font-size: 12.5px; line-height: 1.45; }
      .note hangar-icon { flex: none; margin-top: 2px; }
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
      this.inMore.set(/^\/(auditoria|accesos|usuarios|servidor|estado|seguridad)/.test(e.urlAfterRedirects));
    });
  }

  private lastG = 0;

  /** Otra página cambió el servidor (por ejemplo, actualizó hangar): la ficha de la barra se recarga. */
  reloadSystem(): void {
    this.api.system().then((s) => this.sys.set(s), () => undefined);
  }

  openSearch(): void {
    this.searchOpen.set(true);
    setTimeout(() => document.querySelector<HTMLInputElement>('.rail .search input')?.focus());
  }

  /** Atajos: «/» busca; «g» y luego i, a, b o u va a Inicio, Apps, Backups o Auditoría. */
  onKey(e: KeyboardEvent): void {
    if (!this.session.me() || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector('[role="dialog"]')) return;
    if (e.key === '/') {
      e.preventDefault();
      this.openSearch();
      return;
    }
    if (e.key === 'g') {
      this.lastG = Date.now();
      return;
    }
    const routes: Record<string, string> = { i: '/', a: '/apps', b: '/backups', e: '/estado', s: '/seguridad', u: '/auditoria' };
    if (Date.now() - this.lastG < 1000 && routes[e.key]) {
      this.lastG = 0;
      void this.router.navigateByUrl(routes[e.key]!);
    }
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
