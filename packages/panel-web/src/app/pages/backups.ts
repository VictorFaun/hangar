import { Component, computed, inject, signal, type OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorText, Session } from '../api';
import { ago, bytes, when } from '../format';
import type { BackupFile, BackupList } from '../types';
import { DeleteBackup } from '../ui/delete-backup';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';

const KIND_TEXT = { daily: 'Diario', weekly: 'Semanal', snapshot: 'Snapshot', env: '.env cifrado' } as const;

@Component({
  selector: 'hangar-backups',
  imports: [RouterLink, Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Backups</h1>
        <div class="sub">Respaldos diarios y semanales de las bases, snapshots previos a migraciones y copias cifradas de los .env.</div>
      </div>
    </header>
    <div class="page">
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
                @if (isAdmin) {<th class="desk"></th>}
              </tr>
            </thead>
            <tbody>
              @for (f of files(); track f.ref + f.kind + f.file) {
                <tr>
                  <td><strong>{{ f.ref }}</strong></td>
                  <td><span class="tag k-{{ f.kind }}">{{ kindText[f.kind] }}</span></td>
                  <td class="mono">{{ f.file }}</td>
                  <td class="r num">{{ bytes(f.size) }}</td>
                  <td class="nowrap" [title]="when(f.at)">{{ ago(f.at) }}</td>
                  @if (isAdmin) {
                    <td class="r desk">
                      <span class="row-actions">
                      @if (target(f); as t) {
                        <a class="btn sm" [routerLink]="['/apps', t.app]" [queryParams]="t.query" title="Abre la base de datos de {{ f.ref }} con este respaldo marcado">
                          <hangar-icon name="restore" [size]="14" /> Restaurar
                        </a>
                      }
                      <button class="sm danger-ghost" (click)="remove(f)" [disabled]="!!busy()" title="Eliminar este respaldo" [attr.aria-label]="'Eliminar ' + f.file">
                        @if (busy() === 'delete:' + f.kind + '/' + f.file) {<span class="spinner"></span>} @else {<hangar-icon name="trash" [size]="14" />}
                      </button>
                      </span>
                    </td>
                  }
                </tr>
              } @empty {
                <tr><td [attr.colspan]="isAdmin ? 6 : 5" class="empty">No hay respaldos con este filtro.</td></tr>
              }
            </tbody>
          </table>
        </div>
        <p class="faint hint">
          <span class="phone">Restaurar o eliminar un respaldo se hace desde un computador.</span>
          <span class="desk">
            @if (isAdmin) {
              Restaurar te lleva a la base de datos del entorno con el respaldo marcado; ahí se confirma con tu código TOTP. Eliminar también lo pide y no se puede deshacer. Los .env cifrados se recuperan desde el servidor.
            } @else {
              Restaurar un respaldo lo hace un administrador desde la base de datos del entorno, o con <span class="mono">hangar db restore</span>.
            }
          </span>
        </p>
      } @else if (!error()) {
        <p class="loading">Cargando…</p>
      }
    </div>
  `,
  styles: `
    .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 20px; }
    .stat { padding: 14px 16px; display: grid; gap: 6px; align-content: start; }
        .value { font-size: 22px; font-weight: 650; }
    .hint { font-size: 12px; color: var(--muted); }
    .filters { display: flex; gap: 10px; margin-bottom: 12px; }
    @media (max-width: 760px) {
      .stats { grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 14px; }
      .stats .stat:first-child { grid-column: 1 / -1; }
      .value { font-size: 19px; }
      .filters { flex-direction: column; }
    }
    .r { text-align: right; }
    .k-weekly, .k-snapshot, .k-env { font-family: var(--sans); }
    .k-snapshot { color: var(--data); border-color: color-mix(in srgb, var(--data) 45%, var(--border-strong)); }
    p.hint { margin: 10px 2px 0; font-size: 12.5px; }
    .row-actions { display: inline-flex; gap: 6px; justify-content: flex-end; }
    a.btn.sm { padding: 4px 10px; font-size: 13px; border-radius: var(--radius-sm); gap: 6px; text-decoration: none; }
    a.btn.sm:hover { background: var(--surface-hover); border-color: color-mix(in srgb, var(--text) 22%, var(--border-strong)); color: var(--text); }
  `,
})
export class BackupsPage implements OnInit {
  private readonly api = inject(Api);
  private readonly deleteBackup = inject(DeleteBackup);
  private readonly toasts = inject(Toasts);
  protected readonly busy = signal<string | null>(null);
  protected readonly isAdmin = inject(Session).can('admin');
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

  /** Destino del enlace Restaurar: `<app>[/<comp>]@<env>` → pestaña Base de datos con el archivo marcado. */
  protected target(f: BackupFile): { app: string; query: Record<string, string> } | null {
    if (f.kind === 'env' || !f.file.endsWith('.sql.gz')) return null;
    const m = /^([a-z][a-z0-9-]*)(?:\/([a-z][a-z0-9]*))?@([a-z][a-z0-9-]*)$/.exec(f.ref);
    if (!m) return null;
    return { app: m[1]!, query: { env: m[3]!, ...(m[2] ? { unit: m[2] } : {}), tab: 'database', snapshot: f.file } };
  }
  protected readonly when = when;
  protected readonly bytes = bytes;

  async remove(f: BackupFile): Promise<void> {
    this.busy.set(`delete:${f.kind}/${f.file}`);
    try {
      if (!(await this.deleteBackup.run(f, this.data()?.files ?? []))) return;
      this.toasts.show('ok', 'Respaldo eliminado', `${f.ref} · ${f.file}`);
      this.data.set(await this.api.backups());
    } catch (e) {
      this.toasts.show('bad', 'No se pudo eliminar', errorText(e));
    } finally {
      this.busy.set(null);
    }
  }

  ngOnInit(): void {
    this.api.backups().then(
      (d) => this.data.set(d),
      (e: unknown) => this.error.set(errorText(e)),
    );
  }
}
