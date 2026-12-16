import { Component, effect, inject, input, signal } from '@angular/core';
import { Api, errorText } from '../../api';
import type { VarsList } from '../../types';
import { Dialogs } from '../../ui/dialogs';
import { Icon } from '../../ui/icon';
import { Toasts } from '../../ui/toasts';

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Variables del .env (plan 2.2): los valores nunca se muestran, solo se reemplazan. Solo admin. */
@Component({
  selector: 'hangar-vars',
  imports: [Icon],
  template: `
    <div class="card">
      <div class="card-head">
        <div>
          <h2>Variables de entorno</h2>
          <span class="hint">{{ ref() }} · los valores nunca se muestran: solo se reemplazan</span>
        </div>
        <button class="primary" (click)="startAdd()" [disabled]="!!editing()"><hangar-icon name="plus" />Agregar variable</button>
      </div>
      @if (editing(); as e) {
        <form class="editor" (submit)="$event.preventDefault(); save()">
          <label class="field">
            Clave
            <input name="key" [value]="key()" (input)="key.set($any($event.target).value.trim())" [readonly]="!e.isNew" placeholder="NOMBRE_VARIABLE" autocomplete="off" spellcheck="false" class="mono" />
          </label>
          <label class="field grow">
            Valor nuevo
            <div class="secret">
              <input name="value" [value]="value()" (input)="value.set($any($event.target).value)" [type]="show() ? 'text' : 'password'" autocomplete="new-password" spellcheck="false" placeholder="se guarda sin mostrarse" />
              <button type="button" class="ghost sm" (click)="show.set(!show())" [attr.aria-label]="show() ? 'Ocultar' : 'Mostrar'"><hangar-icon name="eye" [size]="15" /></button>
            </div>
          </label>
          <div class="ed-actions">
            <button type="button" class="ghost" (click)="cancel()">Cancelar</button>
            <button type="submit" class="primary" [disabled]="busy() || !validKey()">
              @if (busy()) {<span class="spinner"></span>}
              Guardar
            </button>
          </div>
          <p class="help">Al guardar, hangar escribe el .env (600) y recarga la API. Pide tu código TOTP.</p>
        </form>
      }
      @if (list(); as l) {
        <table class="grid">
          <thead><tr><th>Clave</th><th>Valor</th><th>Origen</th><th class="r"></th></tr></thead>
          <tbody>
            @for (v of l.vars; track v.key) {
              <tr>
                <td class="mono strong">{{ v.key }}</td>
                <td class="mono" [class.faint]="v.value === '••••••' || v.value === '(vacío)'">{{ v.value }}</td>
                <td>
                  @if (v.source === 'hangar') {
                    <span class="tag">hangar</span>
                  } @else {
                    <span class="tag user">tuya</span>
                  }
                </td>
                <td class="r nowrap">
                  @if (v.source === 'usuario' || v.key === 'DB_PASSWORD') {
                    <button class="sm" (click)="startEdit(v.key)" [disabled]="!!editing()"><hangar-icon name="key" [size]="14" />Reemplazar</button>
                  }
                  @if (v.source === 'usuario') {
                    <button class="sm danger-ghost" (click)="remove(v.key)" [disabled]="busy()"><hangar-icon name="trash" [size]="14" /></button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      } @else if (error()) {
        <div class="pad"><div class="error-box">{{ error() }}</div></div>
      } @else {
        <div class="pad"><div class="skeleton" style="height: 160px"></div></div>
      }
    </div>
    <p class="hint">Las variables de hangar (puerto, URL, base) se calculan solas. El registro puede fijar otras no secretas en <span class="mono">vars:</span>.</p>
  `,
  styles: `
    .card-head h2 { margin-bottom: 2px; }
    .pad { padding: 16px 20px; }
    .strong { font-weight: 650; }
    .tag.user { background: var(--primary-soft); color: var(--accent-ink); }
    .editor { display: grid; grid-template-columns: 260px 1fr auto; gap: 14px; align-items: end; padding: 16px 20px; background: var(--surface-2); border-bottom: 1px solid var(--border); }
    .editor .help { grid-column: 1 / -1; margin: 0; }
    .secret { display: flex; align-items: center; gap: 4px; }
    .secret input { flex: 1; }
    .ed-actions { display: flex; gap: 8px; }
    .hint { font-size: 12.5px; color: var(--muted); margin: 10px 2px 0; }
    td .sm + .sm { margin-left: 6px; }
  `,
})
export class VarsPanel {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  readonly app = input.required<string>();
  readonly env = input.required<string>();
  readonly component = input<string>();
  readonly ref = input('');

  protected readonly list = signal<VarsList | null>(null);
  protected readonly error = signal('');
  protected readonly editing = signal<{ isNew: boolean } | null>(null);
  protected readonly busy = signal(false);
  protected readonly show = signal(false);
  protected readonly key = signal('');
  protected readonly value = signal('');

  constructor() {
    effect(() => void this.load(this.app(), this.env(), this.component()));
  }

  private async load(app: string, env: string, comp?: string): Promise<void> {
    try {
      this.list.set(await this.api.vars(app, env, comp));
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    }
  }

  private base(): string {
    return `/api/apps/${[this.app(), this.env(), this.component()].filter(Boolean).map((x) => encodeURIComponent(x!)).join('/')}/vars`;
  }

  protected validKey(): boolean {
    return KEY.test(this.key());
  }

  startAdd(): void {
    this.key.set('');
    this.value.set('');
    this.show.set(false);
    this.editing.set({ isNew: true });
  }

  startEdit(key: string): void {
    this.key.set(key);
    this.value.set('');
    this.show.set(false);
    this.editing.set({ isNew: false });
  }

  cancel(): void {
    this.editing.set(null);
    this.value.set('');
  }

  async save(): Promise<void> {
    if (!this.validKey()) return;
    this.busy.set(true);
    try {
      const r = await this.api.send('PUT', `${this.base()}/${encodeURIComponent(this.key())}`, { value: this.value() }, `Cambiar ${this.key()} en ${this.ref()} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.toasts.show('ok', `${this.key()} guardada`, 'La API se recargó con el valor nuevo.');
      this.cancel();
      await this.load(this.app(), this.env(), this.component());
    } catch (e) {
      this.toasts.show('bad', 'No se pudo guardar', errorText(e));
    } finally {
      this.busy.set(false);
      this.value.set('');
    }
  }

  async remove(key: string): Promise<void> {
    const ok = await this.dialogs.confirm({ title: `Quitar ${key}`, body: `Se borra del .env de ${this.ref()} y la API se recarga sin ella.`, detail: `hangar vars unset ${this.ref()} ${key}`, confirmText: 'Quitar', danger: true, icon: 'trash' });
    if (!ok) return;
    this.busy.set(true);
    try {
      const r = await this.api.send('DELETE', `${this.base()}/${encodeURIComponent(key)}`, {}, `Quitar ${key} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.toasts.show('ok', `${key} quitada`, this.ref());
      await this.load(this.app(), this.env(), this.component());
    } catch (e) {
      this.toasts.show('bad', 'No se pudo quitar', errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
