import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { Api, errorText, Session, unitPath } from '../../api';
import { ago, bytes, when } from '../../format';
import type { BackupFile } from '../../types';
import { DeleteBackup } from '../../ui/delete-backup';
import { Dialogs } from '../../ui/dialogs';
import { Icon } from '../../ui/icon';
import { Viewport } from '../../ui/viewport';
import { Toasts } from '../../ui/toasts';

const KIND_TEXT: Record<string, string> = { daily: 'diario', weekly: 'semanal', snapshot: 'snapshot' };

/** Base de datos de un entorno: backups, restaurar (admin) y copiar datos de otro entorno (admin). */
@Component({
  selector: 'hangar-database',
  imports: [Icon],
  template: `
    <div class="cols">
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Respaldos de la base</h2>
            <span class="hint">{{ ref() }} · los diarios y semanales los hace el cron; los snapshots, antes de migrar o a mano</span>
          </div>
          @if (session.can('operador')) {
            <button class="soft" (click)="backupNow()" [disabled]="!!busy()">
              @if (busy() === 'backup') {<span class="spinner"></span>} @else {<hangar-icon name="save" />}
              Backup ahora
            </button>
          }
        </div>
        <table class="grid">
          <thead><tr><th>Respaldo</th><th>Tipo</th><th>Cuándo</th><th class="r">Tamaño</th><th class="r"></th></tr></thead>
          <tbody>
            @for (f of files(); track f.kind + f.file) {
              <tr [class.marked]="f.file === highlight()" [attr.id]="f.file === highlight() ? 'marked-backup' : null">
                <td class="mono nowrap">{{ f.file }}</td>
                <td><span class="tag">{{ kindText[f.kind] ?? f.kind }}</span></td>
                <td class="nowrap" [title]="when(f.at)">{{ ago(f.at) }}</td>
                <td class="r num">{{ bytes(f.size) }}</td>
                <td class="r">
                  @if (session.can('admin') && !viewport.mobile()) {
                    <span class="row-actions">
                      @if (f.file.endsWith('.sql.gz')) {
                        <button class="sm" (click)="restore(f)" [disabled]="!!busy()">
                          @if (busy() === 'restore:' + f.file) {<span class="spinner"></span>} @else {<hangar-icon name="restore" [size]="14" />}
                          Restaurar
                        </button>
                      }
                      <button class="sm danger-ghost" (click)="remove(f)" [disabled]="!!busy()" title="Eliminar este respaldo" [attr.aria-label]="'Eliminar ' + f.file">
                        @if (busy() === 'delete:' + f.kind + '/' + f.file) {<span class="spinner"></span>} @else {<hangar-icon name="trash" [size]="14" />}
                      </button>
                    </span>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="5" class="empty">{{ loaded() ? 'Este entorno todavía no tiene respaldos.' : 'Cargando…' }}</td></tr>
            }
          </tbody>
        </table>
      </div>

      @if (session.can('admin') && viewport.mobile()) {
        <div class="desk-only"><hangar-icon name="monitor" [size]="18" /><span><strong>Restaurar un respaldo o copiar datos de otro entorno</strong> se hace desde un computador. Desde aquí puedes hacer un backup.</span></div>
      }
      @if (session.can('admin') && sources().length && !viewport.mobile()) {
        <div class="card clone">
          <div class="card-head"><h2>Copiar datos de otro entorno</h2></div>
          <div class="clone-body">
            <p class="muted">Reemplaza los datos de <strong>{{ env() }}</strong> con los de otro entorno. hangar toma antes un snapshot y anonimiza los datos con <span class="mono">data.sanitize</span>.</p>
            <label class="field">
              Desde
              <select [value]="from()" (change)="from.set($any($event.target).value)">
                @for (s of sources(); track s) {
                  <option [value]="s">{{ s }}</option>
                }
              </select>
            </label>
            <div class="flow"><span class="tag env-{{ from() }}">{{ from() }}</span><hangar-icon name="chevron" [size]="14" /><span class="tag env-{{ env() }}">{{ env() }}</span></div>
            <button class="secondary" (click)="clone()" [disabled]="!!busy()">
              @if (busy() === 'clone') {<span class="spinner"></span>} @else {<hangar-icon name="clone" />}
              Copiar datos
            </button>
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    .cols { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 16px; align-items: start; }
    .cols:has(> .card:only-child) { grid-template-columns: 1fr; }
    .card-head h2 { margin-bottom: 2px; }
    tr.marked td { background: var(--primary-soft); border-top: 1px solid var(--primary); border-bottom: 1px solid var(--primary); }
    .row-actions { display: inline-flex; gap: 6px; justify-content: flex-end; }
    .clone-body { padding: 16px 20px 20px; display: grid; gap: 14px; }
    .clone-body p { margin: 0; font-size: 13px; }
    .flow { display: flex; align-items: center; gap: 8px; color: var(--faint); }
    @media (max-width: 1200px) { .cols { grid-template-columns: 1fr; } }
  `,
})
export class DatabasePanel {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly deleteBackup = inject(DeleteBackup);
  private readonly toasts = inject(Toasts);
  protected readonly session = inject(Session);
  protected readonly viewport = inject(Viewport);
  readonly app = input.required<string>();
  readonly env = input.required<string>();
  readonly component = input<string>();
  readonly ref = input('');
  readonly isProtected = input(false);
  /** Los otros entornos de la app, para copiar datos. */
  readonly envs = input<string[]>([]);
  /** Archivo que se marca y se muestra al cargar (viene del enlace Restaurar de Backups). */
  readonly highlight = input<string>();
  readonly changed = output<void>();

  protected readonly all = signal<BackupFile[]>([]);
  protected readonly loaded = signal(false);
  protected readonly busy = signal<string | null>(null);
  protected readonly from = signal('');
  protected readonly files = computed(() => this.all().filter((f) => f.ref === this.ref() && f.kind !== 'env'));
  protected readonly sources = computed(() => this.envs().filter((e) => e !== this.env()));
  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly bytes = bytes;
  protected readonly kindText = KIND_TEXT;

  constructor() {
    effect(() => void this.load(this.app()));
    effect(() => {
      const h = this.highlight();
      if (h && this.files().some((f) => f.file === h)) setTimeout(() => document.getElementById('marked-backup')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    });
    effect(() => {
      const s = this.sources();
      if (!s.includes(this.from())) this.from.set(s.includes('prod') ? 'prod' : (s[0] ?? ''));
    });
  }

  private async load(app: string): Promise<void> {
    try {
      this.all.set((await this.api.backups(app)).files);
    } finally {
      this.loaded.set(true);
    }
  }

  private async run(key: string, method: () => Promise<unknown>, ok: string, detail: string): Promise<void> {
    this.busy.set(key);
    try {
      const r = await method();
      if (r === undefined) return;
      // Con shared_dirs, hangar avisa que los archivos no acompañan a la base (D-117).
      const note = filesNote(r);
      this.toasts.show(note ? 'info' : 'ok', ok, note ? `${detail}. ${note}` : detail);
      await this.load(this.app());
      this.changed.emit();
    } catch (e) {
      this.toasts.show('bad', 'No se pudo completar', errorText(e));
    } finally {
      this.busy.set(null);
    }
  }

  async backupNow(): Promise<void> {
    const ok = await this.dialogs.confirm({ title: `Backup de ${this.ref()}`, body: 'Hace un dump de la base ahora. Queda aquí, como snapshot.', detail: `hangar db backup ${this.ref()}`, confirmText: 'Hacer backup', icon: 'save' });
    if (ok) await this.run('backup', () => this.api.act(`/api/backups/${unitPath(this.app(), this.env(), this.component())}/run`), 'Backup listo', this.ref());
  }

  async restore(f: BackupFile): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `Restaurar ${f.file}`,
      body: `Reemplaza los datos de ${this.ref()} con este respaldo (${ago(f.at)}). Antes, hangar guarda un snapshot de lo que hay ahora. Pide tu código TOTP.`,
      detail: `hangar db restore ${this.ref()} --snapshot ${f.file}`,
      confirmText: 'Restaurar',
      danger: true,
      icon: 'restore',
      ...(this.isProtected() ? { typeToConfirm: this.app() } : {}),
    });
    if (!ok) return;
    await this.run(
      `restore:${f.file}`,
      () => this.api.act(`/api/apps/${unitPath(this.app(), this.env(), this.component())}/db/restore`, { snapshot: f.file, ...(this.isProtected() ? { confirm: this.app() } : {}) }, `Restaurar la base de ${this.ref()} necesita tu código TOTP.`),
      'Base restaurada',
      `${this.ref()} ← ${f.file}`,
    );
  }

  async remove(f: BackupFile): Promise<void> {
    await this.run(`delete:${f.kind}/${f.file}`, async () => ((await this.deleteBackup.run(f, this.all())) ? {} : undefined), 'Respaldo eliminado', f.file);
  }

  async clone(): Promise<void> {
    const from = this.from();
    const to = this.env();
    const ok = await this.dialogs.confirm({
      title: `Copiar datos de ${from} a ${to}`,
      body: `Los datos actuales de ${to} se reemplazan (queda un snapshot antes). Los datos copiados se anonimizan. Pide tu código TOTP.`,
      detail: `hangar db clone ${this.app()}${this.component() ? '/' + this.component() : ''} --from ${from} --to ${to}`,
      confirmText: 'Copiar datos',
      danger: true,
      icon: 'clone',
      ...(this.isProtected() ? { typeToConfirm: this.app() } : {}),
    });
    if (!ok) return;
    await this.run(
      'clone',
      () =>
        this.api.act(
          `/api/apps/${encodeURIComponent(this.app())}/db/clone`,
          { from, to, ...(this.component() ? { component: this.component() } : {}), ...(this.isProtected() ? { confirm: this.app() } : {}) },
          `Copiar datos a ${to} necesita tu código TOTP.`,
        ),
      'Datos copiados y anonimizados',
      `${from} → ${to}`,
    );
  }
}

/** `files_note` de la respuesta de restaurar (un objeto) o de copiar datos (una lista). */
function filesNote(r: unknown): string | undefined {
  const result = (r as { result?: unknown } | null)?.result;
  const items = Array.isArray(result) ? result : [result];
  const notes = items.map((x) => (x as { files_note?: unknown } | null)?.files_note).filter((n): n is string => typeof n === 'string');
  return notes.length ? [...new Set(notes)].join(' ') : undefined;
}
