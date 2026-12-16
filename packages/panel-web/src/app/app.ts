import { Component, effect, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Api, Session } from './api';
import type { SystemInfo } from './types';
import { DialogHost } from './ui/dialogs';
import { Icon } from './ui/icon';
import { ThemeService } from './ui/theme';
import { ToastHost } from './ui/toasts';

const ROLE_TEXT = { lector: 'Lector', operador: 'Operador', admin: 'Administrador' } as const;

@Component({
  selector: 'hangar-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon, DialogHost, ToastHost],
  template: `
    @if (session.me(); as me) {
      <header class="appbar">
        <a class="brand" routerLink="/">
          <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8c6cff" /><stop offset="1" stop-color="#5a32d6" /></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#hg)" /><path d="M6 21 16 9l10 12h-4l-6-7-6 7z" fill="#fff" /><rect x="9" y="22.5" width="14" height="2.5" rx="1" fill="#fff" opacity=".75" /></svg>
          <span>Hangar</span>
        </a>
        <form class="search" role="search" (submit)="search($event, q.value)">
          <hangar-icon name="search" [size]="17" />
          <input #q type="search" placeholder="Buscar apps o dominios" aria-label="Buscar apps o dominios" />
        </form>
        <span class="grow"></span>
        <div class="server" [title]="sys() ? sys()!.versions.os : ''">
          <span class="dot" [class.ok]="!!sys()"></span>
          <strong>{{ sys()?.hostname ?? 'servidor' }}</strong>
          <span class="faint">{{ sys() ? 'hangar ' + sys()!.versions.hangar : 'conectando…' }}</span>
        </div>
        <button class="ghost icon-btn" (click)="theme.toggle()" [title]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'" [attr.aria-label]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'">
          <hangar-icon [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="19" />
        </button>
        <div class="who">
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
        <main><router-outlet /></main>
      </div>
    } @else {
      <router-outlet />
    }
    <hangar-dialogs />
    <hangar-toasts />
  `,
  styles: `
    .appbar { position: sticky; top: 0; z-index: 30; height: 64px; display: flex; align-items: center; gap: 14px; padding: 0 20px 0 22px; background: var(--surface); border-bottom: 1px solid var(--border); }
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
    nav a { display: flex; align-items: center; gap: 14px; color: var(--text-2); padding: 11px 14px; border-radius: 10px; font-weight: 600; font-size: 14.5px; text-decoration: none; }
    nav a hangar-icon { color: var(--muted); }
    nav a:hover { background: var(--surface-hover); text-decoration: none; }
    nav a.active { background: var(--primary-soft); color: var(--accent-ink); }
    nav a.active hangar-icon { color: var(--accent-ink); }
    .new { display: flex; align-items: center; justify-content: center; gap: 8px; margin: 4px 2px 0; padding: 10px 14px; border-radius: 10px; background: var(--primary); color: var(--primary-ink); font-weight: 650; text-decoration: none; }
    .new:hover { background: var(--primary-hover); text-decoration: none; }
    .side-foot { margin-top: auto; display: flex; gap: 8px; align-items: flex-start; font-size: 12px; color: var(--muted); padding: 12px; border-radius: 10px; background: var(--bg); }
    .side-foot hangar-icon { color: var(--accent-ink); margin-top: 2px; }
    main { min-width: 0; }
    @media (max-width: 1100px) { .server { display: none; } .who-text { display: none; } }
  `,
})
export class App {
  protected readonly session = inject(Session);
  protected readonly theme = inject(ThemeService);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly roleText = ROLE_TEXT;
  protected readonly sys = signal<SystemInfo | null>(null);

  constructor() {
    // Ficha del servidor de la barra lateral: se carga al ingresar.
    effect(() => {
      if (this.session.me() && !this.sys()) this.api.system().then((s) => this.sys.set(s), () => undefined);
    });
  }

  search(ev: Event, q: string): void {
    ev.preventDefault();
    void this.router.navigate(['/apps'], { queryParams: { q: q.trim() || null } });
  }

  async logout(): Promise<void> {
    await this.api.logout();
    this.sys.set(null);
    await this.router.navigate(['/login']);
  }
}
