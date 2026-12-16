import { Component, inject, signal, type OnInit } from '@angular/core';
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
};

@Component({
  selector: 'hangar-access',
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Accesos al panel</h1>
        <div class="sub">Ingresos, intentos fallidos y bloqueos. Solo lo ven los administradores.</div>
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
            @for (e of rows(); track $index) {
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
})
export class AccessPage implements OnInit {
  private readonly api = inject(Api);
  protected readonly rows = signal<PanelEvent[]>([]);
  protected readonly error = signal('');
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
