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
      <div class="shell">
        <aside class="side">
          <a class="brand" routerLink="/">
            <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#f5b642" /><path d="M6 21 16 9l10 12h-4l-6-7-6 7z" fill="#1b2440" /><rect x="9" y="22.5" width="14" height="2.5" rx="1" fill="#1b2440" /></svg>
            <span>Hangar</span>
          </a>

          <div class="server">
            <span class="dot" [class.ok]="!!sys()"></span>
            <div class="server-text">
              <strong>{{ sys()?.hostname ?? 'servidor' }}</strong>
              <span>{{ sys() ? 'hangar ' + sys()!.versions.hangar : 'conectando…' }}</span>
            </div>
          </div>

          <nav>
            <span class="group">General</span>
            <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"><hangar-icon name="home" [size]="17" />Inicio</a>
            <a routerLink="/backups" routerLinkActive="active"><hangar-icon name="db" [size]="17" />Backups</a>
            <span class="group">Registro</span>
            <a routerLink="/auditoria" routerLinkActive="active"><hangar-icon name="audit" [size]="17" />Auditoría</a>
            @if (session.can('admin')) {
              <a routerLink="/accesos" routerLinkActive="active"><hangar-icon name="users" [size]="17" />Accesos</a>
            }
          </nav>

          <div class="foot">
            <button class="ghost theme" (click)="theme.toggle()" [attr.aria-label]="theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro'">
              <hangar-icon [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" [size]="16" />
              {{ theme.theme() === 'dark' ? 'Tema claro' : 'Tema oscuro' }}
            </button>
            <div class="who">
              <div class="avatar">{{ me.username.slice(0, 1).toUpperCase() }}</div>
              <div class="who-text">
                <strong>{{ me.username }}</strong>
                <span>{{ roleText[me.role] }}</span>
              </div>
              <button class="ghost logout" title="Cerrar sesión" aria-label="Cerrar sesión" (click)="logout()"><hangar-icon name="logout" [size]="17" /></button>
            </div>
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
    .shell { display: grid; grid-template-columns: 236px 1fr; min-height: 100vh; background: linear-gradient(to right, var(--brand) 236px, transparent 236px); }
    .side { background: var(--brand); color: #b9c2d6; display: flex; flex-direction: column; padding: 18px 12px 14px; position: sticky; top: 0; height: 100vh; border-right: 1px solid rgba(255,255,255,0.04); }
    .brand { display: flex; align-items: center; gap: 10px; color: #fff; font-weight: 680; font-size: 16.5px; letter-spacing: -0.01em; padding: 2px 8px 18px; text-decoration: none; }
    .server { display: flex; align-items: center; gap: 10px; margin: 0 2px 18px; padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.06); }
    .server .dot { background: #6b7489; }
    .server .dot.ok { background: #2fd17e; box-shadow: 0 0 0 3px rgba(47,209,126,0.18); }
    .server-text { display: grid; line-height: 1.3; min-width: 0; }
    .server-text strong { color: #fff; font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; }
    .server-text span { font-size: 11.5px; color: #8e98ad; }
    nav { display: grid; gap: 1px; }
    .group { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.08em; color: #6f7a92; font-weight: 650; padding: 14px 10px 6px; }
    .group:first-child { padding-top: 0; }
    nav a { display: flex; align-items: center; gap: 11px; color: #b9c2d6; padding: 7px 10px; border-radius: 7px; font-weight: 530; text-decoration: none; }
    nav a hangar-icon { opacity: 0.8; }
    nav a:hover { background: rgba(255,255,255,0.05); color: #fff; }
    nav a.active { background: rgba(255,255,255,0.09); color: #fff; }
    nav a.active hangar-icon { color: var(--accent); opacity: 1; }
    .foot { margin-top: auto; display: grid; gap: 8px; }
    .theme { justify-content: flex-start; color: #9aa5bb; font-weight: 520; padding: 7px 10px; }
    .theme:hover { background: rgba(255,255,255,0.05); color: #fff; }
    .who { display: flex; align-items: center; gap: 10px; padding: 12px 6px 2px 8px; border-top: 1px solid rgba(255,255,255,0.07); }
    .avatar { width: 30px; height: 30px; border-radius: 9px; background: linear-gradient(135deg, #f5b642, #e8892c); color: #1b2440; display: grid; place-items: center; font-weight: 750; font-size: 13px; }
    .who-text { display: grid; line-height: 1.25; flex: 1; min-width: 0; }
    .who-text strong { color: #fff; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .who-text span { font-size: 11.5px; color: #8e98ad; }
    .logout { color: #8e98ad; padding: 6px; }
    .logout:hover { background: rgba(255,255,255,0.08); color: #fff; }
    main { min-width: 0; }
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

  async logout(): Promise<void> {
    await this.api.logout();
    this.sys.set(null);
    await this.router.navigate(['/login']);
  }
}
