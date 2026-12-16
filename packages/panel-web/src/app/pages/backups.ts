import { Component, computed, inject, signal, type OnInit } from '@angular/core';
import { Api, errorText } from '../api';
import { ago, bytes, when } from '../format';
import type { BackupList } from '../types';

const KIND_TEXT = { daily: 'Diario', weekly: 'Semanal', snapshot: 'Snapshot', env: '.env cifrado' } as const;

@Component({
  selector: 'hangar-backups',
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1>Backups</h1>
          <p>Respaldos diarios y semanales de las bases, snapshots previos a migraciones y copias cifradas de los .env.</p>
        </div>
      </div>
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
      @if (data(); as d) {
        <div class="stats">
          <div class="card stat">
            <span class="label">Último respaldo</span>
            <span class="value">{{ ago(d.last_run?.at) }}</span>
            <span class="hint">{{ when(d.last_run?.at) }}</span>
          </div>
          <div class="card stat">
            <span class="label">Resultado</span>
            @if (d.last_run; as r) {
              <span><span class="pill {{ r.ok ? 'ok' : 'bad' }}">{{ r.ok ? 'correcto' : 'con errores' }}</span></span>
              <span class="hint">Copia remota: {{ r.remote_ok === undefined ? 'no configurada' : r.remote_ok ? 'subida' : 'falló' }}</span>
            } @else {
              <span class="muted">Todavía no corre</span>
            }
          </div>
          <div class="card stat">
            <span class="label">Archivos locales</span>
            <span class="value num">{{ d.files.length }}</span>
            <span class="hint num">{{ bytes(total()) }} en total</span>
          </div>
        </div>
        <div class="filters">
          <select (change)="ref.set($any($event.target).value)">
            <option value="">Todos los entornos</option>
            @for (r of refs(); track r) {
              <option [value]="r">{{ r }}</option>
            }
          </select>
          <div class="segmented">
            @for (k of kinds; track k.id) {
              <button [class.active]="kind() === k.id" (click)="kind.set(k.id)">{{ k.label }}</button>
            }
          </div>
        </div>
        <div class="card">
          <table class="grid">
            <thead>
              <tr>
                <th>Entorno</th>
                <th>Tipo</th>
                <th>Archivo</th>
                <th class="r">Tamaño</th>
                <th>Fecha</th>
              </tr>
            </thead>
            <tbody>
              @for (f of files(); track f.ref + f.file) {
                <tr>
                  <td><strong>{{ f.ref }}</strong></td>
                  <td><span class="tag k-{{ f.kind }}">{{ kindText[f.kind] }}</span></td>
                  <td class="mono">{{ f.file }}</td>
                  <td class="r num">{{ bytes(f.size) }}</td>
                  <td class="nowrap" [title]="when(f.at)">{{ ago(f.at) }}</td>
                </tr>
              } @empty {
                <tr><td colspan="5" class="empty">No hay respaldos con este filtro.</td></tr>
              }
            </tbody>
          </table>
        </div>
        <p class="faint hint">Restaurar un backup se hará desde aquí en la etapa de administración (pide el código TOTP). Por ahora: <span class="mono">hangar db restore</span>.</p>
      } @else if (!error()) {
        <p class="loading">Cargando…</p>
      }
    </div>
  `,
  styles: `
    .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 20px; }
    .stat { padding: 14px 16px; display: grid; gap: 6px; align-content: start; }
    .label { font-size: 12px; color: var(--muted); font-weight: 560; }
    .value { font-size: 22px; font-weight: 650; }
    .hint { font-size: 12px; color: var(--muted); }
    .filters { display: flex; gap: 10px; margin-bottom: 12px; }
    .r { text-align: right; }
    .k-weekly { background: #e7edff; color: #2a46a8; }
    .k-snapshot { background: #fff3dd; color: #8a5a00; }
    .k-env { background: #f1e9ff; color: #6b3fb8; }
    p.hint { margin: 10px 2px 0; font-size: 12.5px; }
  `,
})
export class BackupsPage implements OnInit {
  private readonly api = inject(Api);
  protected readonly data = signal<BackupList | null>(null);
  protected readonly error = signal('');
  protected readonly ref = signal('');
  protected readonly kind = signal<'all' | 'daily' | 'weekly' | 'snapshot' | 'env'>('all');
  protected readonly kinds = [
    { id: 'all', label: 'Todos' },
    { id: 'daily', label: 'Diarios' },
    { id: 'weekly', label: 'Semanales' },
    { id: 'snapshot', label: 'Snapshots' },
    { id: 'env', label: '.env' },
  ] as const;
  protected readonly kindText = KIND_TEXT;
  protected readonly refs = computed(() => [...new Set((this.data()?.files ?? []).map((f) => f.ref))].sort());
  protected readonly files = computed(() =>
    (this.data()?.files ?? []).filter((f) => (!this.ref() || f.ref === this.ref()) && (this.kind() === 'all' || f.kind === this.kind())),
  );
  protected readonly total = computed(() => (this.data()?.files ?? []).reduce((n, f) => n + f.size, 0));
  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly bytes = bytes;

  ngOnInit(): void {
    this.api.backups().then(
      (d) => this.data.set(d),
      (e: unknown) => this.error.set(errorText(e)),
    );
  }
}
