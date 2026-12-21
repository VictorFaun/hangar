import { Component, ElementRef, Injectable, computed, effect, inject, signal, viewChild } from '@angular/core';
import { Icon } from './icon';

export interface ConfirmOptions {
  title: string;
  body: string;
  /** Detalle técnico (por ejemplo el comando de hangar que se va a correr). */
  detail?: string;
  confirmText: string;
  danger?: boolean;
  /** Si se indica, hay que escribirlo para habilitar el botón (plan 2.1, capa 7). */
  typeToConfirm?: string;
  icon?: string;
  /** Lista bajo el texto: lo que va a pasar y, con warn, lo que conviene saber. */
  points?: { text: string; warn?: boolean }[];
}

interface Pending {
  kind: 'confirm' | 'totp';
  opts: ConfirmOptions;
  resolve: (v: string | null) => void;
}

/** Diálogos modales: confirmar una acción y pedir el código TOTP. */
@Injectable({ providedIn: 'root' })
export class Dialogs {
  readonly current = signal<Pending | null>(null);

  confirm(opts: ConfirmOptions): Promise<boolean> {
    return this.open('confirm', opts).then((v) => v !== null);
  }

  /** Devuelve el código escrito o null si se cancela. */
  totp(reason: string): Promise<string | null> {
    return this.open('totp', { title: 'Confirma con tu código', body: reason, confirmText: 'Confirmar', icon: 'shield' });
  }

  close(value: string | null): void {
    const c = this.current();
    this.current.set(null);
    c?.resolve(value);
  }

  private open(kind: Pending['kind'], opts: ConfirmOptions): Promise<string | null> {
    this.current()?.resolve(null);
    return new Promise((resolve) => this.current.set({ kind, opts, resolve }));
  }
}

@Component({
  selector: 'hangar-dialogs',
  imports: [Icon],
  template: `
    @if (dialogs.current(); as d) {
      <div class="overlay" (click)="dialogs.close(null)" (keydown.escape)="dialogs.close(null)">
        <form class="dialog" role="dialog" aria-modal="true" [attr.aria-label]="d.opts.title" (click)="$event.stopPropagation()" (submit)="submit($event)">
          <div class="head">
            <span class="ic" [class.danger]="d.opts.danger"><hangar-icon [name]="d.opts.icon ?? (d.opts.danger ? 'alert' : 'check')" [size]="18" /></span>
            <div>
              <h2>{{ d.opts.title }}</h2>
              <p>{{ d.opts.body }}</p>
            </div>
          </div>
          @if (d.opts.points?.length) {
            <ul class="points">
              @for (pt of d.opts.points; track $index) {
                <li [class.warn]="pt.warn"><hangar-icon [name]="pt.warn ? 'alert' : 'check'" [size]="14" /><span>{{ pt.text }}</span></li>
              }
            </ul>
          }
          @if (d.opts.detail) {
            <code class="cmd">{{ d.opts.detail }}</code>
          }
          @if (d.kind === 'totp') {
            <input #field class="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" (input)="value.set($any($event.target).value)" />
            <p class="hint">El código de tu app de autenticación. Vale para las acciones de los próximos 5 minutos.</p>
          } @else if (d.opts.typeToConfirm) {
            <label class="field">
              <span>Escribe <strong class="mono">{{ d.opts.typeToConfirm }}</strong> para confirmar</span>
              <input #field name="confirm" autocomplete="off" spellcheck="false" (input)="value.set($any($event.target).value)" />
            </label>
          }
          <div class="actions">
            <button type="button" (click)="dialogs.close(null)">Cancelar</button>
            <button [class.danger]="d.opts.danger" [class.primary]="!d.opts.danger" [disabled]="!ready()">{{ d.opts.confirmText }}</button>
          </div>
        </form>
      </div>
    }
  `,
  styles: `
    .overlay { position: fixed; inset: 0; z-index: 50; background: var(--overlay); display: grid; place-items: center; padding: 20px; animation: fade 0.12s ease-out; }
    .dialog { width: 460px; max-width: 100%; background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--radius); box-shadow: var(--shadow-lg); padding: 20px; display: grid; gap: 16px; transform-origin: center top; animation: unfold 0.18s var(--ease); }
    .head { display: flex; gap: 14px; align-items: flex-start; }
    .head p { margin: 4px 0 0; color: var(--muted); }
    .head h2 { font-size: 16px; }
    .ic { width: 34px; height: 34px; border-radius: var(--radius-sm); display: grid; place-items: center; flex: none; border: 1px solid var(--border-strong); color: var(--text-2); }
    .ic.danger { border-color: color-mix(in srgb, var(--bad-dot) 50%, transparent); background: var(--bad-bg); color: var(--bad); }
    .cmd { display: block; font: 12.5px/1.5 var(--mono); background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 8px 10px; color: var(--text-2); overflow-wrap: anywhere; }
    .cmd::before { content: '$ '; color: var(--faint); }
    .points { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-height: 46vh; overflow: auto; }
    .points li { display: flex; gap: 10px; align-items: flex-start; color: var(--text-2); font-size: 13.5px; line-height: 1.45; }
    .points li hangar-icon { flex: none; margin-top: 2px; color: var(--ok); }
    .points li.warn { color: var(--text); }
    .points li.warn hangar-icon { color: var(--warn); }
    .code { font: 600 24px/1 var(--mono); letter-spacing: 0.45em; text-align: center; padding: 12px; }
    .hint { margin: -6px 0 0; font-size: 12px; color: var(--muted); }
    .field span { font-weight: 500; color: var(--muted); }
    .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
    /* Celular: hoja que sube desde abajo, con botones grandes (D-086). */
    @media (max-width: 760px) {
      .overlay { place-items: end stretch; padding: 0; }
      .dialog { width: 100%; border-radius: 12px 12px 0 0; border-bottom: 0; padding: 20px 18px calc(18px + env(safe-area-inset-bottom)); animation: sheet 0.24s var(--ease); }
      .actions { display: grid; grid-template-columns: 1fr 1fr; }
      .actions button { min-height: 46px; }
      @keyframes sheet { from { transform: translateY(100%); } }
    }
  `,
})
export class DialogHost {
  protected readonly dialogs = inject(Dialogs);
  protected readonly value = signal('');
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');

  protected readonly ready = computed(() => {
    const d = this.dialogs.current();
    if (!d) return false;
    if (d.kind === 'totp') return /^\d{6}$/.test(this.value().trim());
    return !d.opts.typeToConfirm || this.value().trim() === d.opts.typeToConfirm;
  });

  constructor() {
    effect(() => {
      if (this.dialogs.current()) {
        this.value.set('');
        setTimeout(() => this.field()?.nativeElement.focus());
      }
    });
  }

  submit(ev: Event): void {
    ev.preventDefault();
    if (this.ready()) this.dialogs.close(this.value().trim() || 'ok');
  }
}
