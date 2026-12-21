import { Component, computed, inject, signal, type OnInit } from '@angular/core';
import { Api, errorText } from '../api';
import { ago, when } from '../format';
import type { PanelEvent } from '../types';

const EVENT_TEXT: Record<string, [string, 'ok' | 'warn' | 'bad' | 'idle']> = {
  login: ['ingresó', 'ok'],
  'login-fallido': ['intento fallido', 'warn'],
  'login-bloqueado': ['cuenta bloqueada', 'bad'],
  logout: ['cerró sesión', 'idle'],
  reauth: ['confirmó con TOTP', 'ok'],
  'reauth-fallida': ['falló la confirmación', 'warn'],
  rechazado: ['petición rechazada', 'bad'],
  'sin-sesion': ['sin sesión', 'warn'],
  'sesion-vencida': ['sesión vencida', 'warn'],
  'fuera-de-red': ['fuera de la red permitida', 'bad'],
  'usuario-creado': ['creó un usuario', 'idle'],
  'usuario-rol': ['cambió un rol', 'idle'],
  'usuario-contrasena': ['cambió una contraseña', 'idle'],
  'usuario-2fa': ['dio un 2FA nuevo', 'idle'],
  'usuario-quitado': ['quitó un usuario', 'idle'],
};

/** Eventos que son un intento rechazado (P5). */
const DENIED = new Set(['rechazado', 'sin-sesion', 'sesion-vencida', 'fuera-de-red', 'login-fallido', 'login-bloqueado', 'reauth-fallida']);

@Component({
  selector: 'hangar-access',
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Accesos al panel</h1>
        <div class="sub">Ingresos, intentos fallidos, peticiones rechazadas y bloqueos. Solo lo ven los administradores.</div>
      </div>
      <div class="segmented">
        <button [class.active]="!onlyDenied()" (click)="onlyDenied.set(false)">Todo</button>
        <button [class.active]="onlyDenied()" (click)="onlyDenied.set(true)">Rechazos @if (deniedCount()) {<span class="badge">{{ deniedCount() }}</span>}</button>
      </div>
    </header>
    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
      <div class="card">
        <table class="grid">
          <thead>
            <tr><th>Cuándo</th><th>Usuario</th><th>IP</th><th>Evento</th><th>Detalle</th></tr>
          </thead>
          <tbody>
            @for (e of shown(); track $index) {
              <tr>
                <td class="nowrap" [title]="when(e.ts)">{{ ago(e.ts) }}</td>
                <td>{{ e.username }}</td>
                <td class="mono">{{ e.ip }}</td>
                <td><span class="pill {{ text(e.event)[1] }}">{{ text(e.event)[0] }}</span></td>
                <td class="muted">{{ e.detail ?? '' }}</td>
              </tr>
            } @empty {
              <tr><td colspan="5" class="empty">Sin eventos.</td></tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
  styles: `
    .topbar .titles { flex: 1; }
    .badge { font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--bad-dot); color: #fff; font-weight: 700; margin-left: 4px; }
    td.muted { font-family: var(--mono); font-size: 12.5px; }
  `,
})
export class AccessPage implements OnInit {
  private readonly api = inject(Api);
  protected readonly rows = signal<PanelEvent[]>([]);
  protected readonly error = signal('');
  protected readonly onlyDenied = signal(false);
  protected readonly shown = computed(() => (this.onlyDenied() ? this.rows().filter((e) => DENIED.has(e.event)) : this.rows()));
  protected readonly deniedCount = computed(() => this.rows().filter((e) => DENIED.has(e.event)).length);
  protected readonly ago = ago;
  protected readonly when = when;

  ngOnInit(): void {
    this.api.access().then(
      (r) => this.rows.set(r),
      (e: unknown) => this.error.set(errorText(e)),
    );
  }

  text(event: string): [string, 'ok' | 'warn' | 'bad' | 'idle'] {
    return EVENT_TEXT[event] ?? [event, 'idle'];
  }
}
