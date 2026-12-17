import { Component, inject, signal, type OnInit } from '@angular/core';
import { Api, errorText } from '../api';
import { ago, ORIGIN_TEXT, resultTone, RESULT_TEXT, when } from '../format';
import type { AuditEntry } from '../types';

@Component({
  selector: 'hangar-audit',
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Auditoría</h1>
        <div class="sub">Todo lo que cambió en el servidor, desde la terminal, CI, el panel o tareas programadas.</div>
      </div>
    </header>
    <div class="page">
      <form class="filters card" (submit)="search($event)">
        <label class="field">App <input name="app" [value]="f.app" (input)="f.app = $any($event.target).value" placeholder="todas" maxlength="40" /></label>
        <label class="field">Usuario <input name="user" [value]="f.user" (input)="f.user = $any($event.target).value" placeholder="todos" maxlength="64" /></label>
        <label class="field">Acción <input name="command" [value]="f.command" (input)="f.command = $any($event.target).value" placeholder="deploy, rollback…" maxlength="40" /></label>
        <label class="field"
          >Origen
          <select name="origin" (change)="f.origin = $any($event.target).value">
            <option value="">Todos</option>
            @for (o of origins; track o[0]) {
              <option [value]="o[0]">{{ o[1] }}</option>
            }
          </select>
        </label>
        <button class="primary">Buscar</button>
      </form>
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
      <div class="card">
        <table class="grid">
          <thead>
            <tr>
              <th>Cuándo</th>
              <th>Origen</th>
              <th>Usuario</th>
              <th>Acción</th>
              <th>Detalle</th>
              <th>Resultado</th>
            </tr>
          </thead>
          <tbody>
            @for (e of rows(); track $index) {
              <tr>
                <td class="nowrap" [title]="when(e.ts)">{{ ago(e.ts) }}</td>
                <td><span class="tag o-{{ e.origin }}">{{ originText[e.origin] ?? e.origin }}</span></td>
                <td>
                  {{ e.user }}
                  @if (e.ip) {
                    <div class="faint mono small">{{ e.ip }}</div>
                  }
                </td>
                <td class="mono">{{ e.command }}</td>
                <td class="args">{{ args(e) }}</td>
                <td>
                  <span class="pill {{ resultTone(e.result) }}">{{ resultText[e.result] ?? e.result }}</span>
                  @if (e.error) {
                    <div class="err">{{ e.error }}</div>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="empty">{{ loading() ? 'Cargando…' : 'Sin registros con estos filtros.' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
  styles: `
    .filters { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) auto; gap: 12px; align-items: end; padding: 14px 16px; margin-bottom: 16px; }
    .args { color: var(--muted); font-size: 12.5px; max-width: 420px; }
    .small { font-size: 11.5px; }
    .err { font-size: 12px; color: var(--warn); margin-top: 3px; }
    .o-ci { background: #e7edff; color: #2a46a8; }
    .o-panel { background: #fff3dd; color: #8a5a00; }
    .o-cron { background: #e9f4f4; color: #1f6b6b; }
    @media (max-width: 760px) {
      .filters { grid-template-columns: 1fr 1fr; gap: 10px; padding: 12px; margin-bottom: 12px; }
      .filters > :last-child { grid-column: 1 / -1; }
      .args { max-width: none; }
    }
  `,
})
export class AuditPage implements OnInit {
  private readonly api = inject(Api);
  protected readonly rows = signal<AuditEntry[]>([]);
  protected readonly error = signal('');
  protected readonly loading = signal(false);
  protected readonly f = { app: '', user: '', command: '', origin: '' };
  protected readonly origins = Object.entries(ORIGIN_TEXT);
  protected readonly originText = ORIGIN_TEXT;
  protected readonly resultText = RESULT_TEXT;
  protected readonly resultTone = resultTone;
  protected readonly ago = ago;
  protected readonly when = when;

  ngOnInit(): void {
    void this.load();
  }

  search(ev: Event): void {
    ev.preventDefault();
    void this.load();
  }

  args(e: AuditEntry): string {
    return Object.entries(e.args)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join(' · ');
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.rows.set(await this.api.audit({ ...this.f, limit: 300 }));
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }
}
