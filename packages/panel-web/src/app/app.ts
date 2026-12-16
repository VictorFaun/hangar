import { Component, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Api, Session } from './api';

const ROLE_TEXT = { lector: 'Lector', operador: 'Operador', admin: 'Administrador' } as const;

@Component({
  selector: 'hangar-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    @if (session.me(); as me) {
      <div class="shell">
        <aside class="side">
          <a class="brand" routerLink="/">
            <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#2a3758" /><path d="M6 21 16 9l10 12h-4l-6-7-6 7z" fill="#f5b642" /><rect x="9" y="22" width="14" height="2.5" rx="1" fill="#f5b642" /></svg>
            <span>Hangar</span>
          </a>
          <nav>
            <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h14v4H3zM3 10h6v6H3zM11 10h6v6h-6z" /></svg>Inicio
            </a>
            <a routerLink="/backups" routerLinkActive="active">
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5c0-1.1 2.7-2 6-2s6 .9 6 2v10c0 1.1-2.7 2-6 2s-6-.9-6-2zM4 5c0 1.1 2.7 2 6 2s6-.9 6-2M4 10c0 1.1 2.7 2 6 2s6-.9 6-2" fill="none" stroke-width="1.6" /></svg>Backups
            </a>
            <a routerLink="/auditoria" routerLinkActive="active">
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3h7l3 3v11H5zM8 9h5M8 12h5M8 15h3" fill="none" stroke-width="1.6" /></svg>Auditoría
            </a>
            @if (session.can('admin')) {
              <a routerLink="/accesos" routerLinkActive="active">
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM4 17c0-3.3 2.7-5 6-5s6 1.7 6 5" fill="none" stroke-width="1.6" /></svg>Accesos
              </a>
            }
          </nav>
          <div class="who">
            <div class="avatar">{{ me.username.slice(0, 1).toUpperCase() }}</div>
            <div class="who-text">
              <strong>{{ me.username }}</strong>
              <span>{{ roleText[me.role] }}</span>
            </div>
            <button class="ghost logout" title="Cerrar sesión" (click)="logout()">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M8 4H4v12h4M12 6l4 4-4 4M16 10H8" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>
            </button>
          </div>
        </aside>
        <main><router-outlet /></main>
      </div>
    } @else {
      <router-outlet />
    }
  `,
  styles: `
    .shell { display: grid; grid-template-columns: 224px 1fr; min-height: 100vh; background: linear-gradient(to right, var(--brand) 224px, transparent 224px); }
    .side { background: var(--brand); color: #c9d1e3; display: flex; flex-direction: column; padding: 18px 12px; position: sticky; top: 0; height: 100vh; }
    .brand { display: flex; align-items: center; gap: 10px; color: #fff; font-weight: 650; font-size: 17px; padding: 4px 8px 22px; text-decoration: none; }
    nav { display: grid; gap: 2px; }
    nav a { display: flex; align-items: center; gap: 10px; color: #c9d1e3; padding: 8px 10px; border-radius: 6px; font-weight: 520; text-decoration: none; }
    nav a svg { width: 18px; height: 18px; fill: currentColor; stroke: currentColor; opacity: 0.85; }
    nav a:hover { background: rgba(255,255,255,0.06); color: #fff; }
    nav a.active { background: rgba(255,255,255,0.1); color: #fff; box-shadow: inset 3px 0 0 var(--accent); }
    .who { margin-top: auto; display: flex; align-items: center; gap: 10px; padding: 12px 8px 2px; border-top: 1px solid rgba(255,255,255,0.08); }
    .avatar { width: 30px; height: 30px; border-radius: 50%; background: var(--accent); color: var(--brand); display: grid; place-items: center; font-weight: 700; }
    .who-text { display: grid; line-height: 1.25; flex: 1; min-width: 0; }
    .who-text strong { color: #fff; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .who-text span { font-size: 12px; color: #9aa6bf; }
    .logout { color: #9aa6bf; padding: 6px; }
    .logout:hover { background: rgba(255,255,255,0.08); color: #fff; }
    main { min-width: 0; }
  `,
})
export class App {
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly roleText = ROLE_TEXT;

  async logout(): Promise<void> {
    await this.api.logout();
    await this.router.navigate(['/login']);
  }
}
