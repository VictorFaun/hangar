import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { Api, errorText } from '../../api';
import type { RegistryPreview } from '../../types';
import { ChangesList } from './changes';
import { Icon } from '../../ui/icon';
import { Toasts } from '../../ui/toasts';

/** Edición del registro de la app (Nginx incluido): vista previa del diff y guardar con apply. Solo admin. */
@Component({
  selector: 'hangar-registry',
  imports: [Icon, ChangesList],
  template: `
    <div class="card">
      <div class="card-head">
        <div>
          <h2>Registro de {{ app() }}</h2>
          <span class="hint mono">/etc/hangar/apps/{{ app() }}.yml</span>
        </div>
        <div class="head-actions">
          @if (dirty()) {
            <button class="ghost" (click)="discard()">Descartar</button>
          }
          <button class="secondary" (click)="preview()" [disabled]="!dirty() || busy()">
            @if (busy() === 'preview') {<span class="spinner"></span>} @else {<hangar-icon name="eye" />}
            Ver cambios
          </button>
          <button class="primary" (click)="save()" [disabled]="!previewed() || busy()">
            @if (busy() === 'save') {<span class="spinner"></span>} @else {<hangar-icon name="check" />}
            Guardar y aplicar
          </button>
        </div>
      </div>
      @if (original() === null && !error()) {
        <div class="pad"><div class="skeleton" style="height: 260px"></div></div>
      } @else {
        <textarea spellcheck="false" [rows]="rows()" [value]="text()" (input)="edit($any($event.target).value)" aria-label="Registro en YAML"></textarea>
      }
      @if (error()) {
        <div class="pad"><div class="error-box">{{ error() }}</div></div>
      }
    </div>

    @if (plan(); as p) {
      <div class="card plan">
        <div class="card-head">
          <h2>Lo que va a cambiar</h2>
          @if (p.domainsChanged) {
            <span class="tag lock"><hangar-icon name="lock" [size]="12" />cambia dominios: pide TOTP</span>
          }
        </div>
        @if (p.applyError) {
          <div class="pad"><div class="error-box">{{ p.applyError }}</div></div>
        }
        @for (d of badDns(); track d.domain) {
          <div class="pad slim">
            <div class="notice"><hangar-icon name="dns" [size]="16" /><div><strong>{{ d.domain }}</strong> no apunta a este servidor. Agrega un registro A hacia <span class="mono">{{ p.ip ?? 'la IP del servidor' }}</span> antes de guardar, o el certificado no se podrá emitir.</div></div>
          </div>
        }
        <hangar-changes [changes]="p.changes" />
      </div>
    }
  `,
  styles: `
    .card-head h2 { margin-bottom: 2px; }
    .head-actions { display: flex; gap: 8px; }
    .pad { padding: 16px 20px; }
    .pad.slim { padding: 8px 20px 0; }
    textarea { border: 0; border-radius: 0 0 var(--radius) var(--radius); padding: 16px 20px; background: var(--surface); min-height: 260px; }
    textarea:focus { box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--focus) 35%, transparent); }
    .plan { margin-top: 16px; }
  `,
})
export class RegistryEditor {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  readonly app = input.required<string>();
  readonly saved = output<void>();

  protected readonly original = signal<string | null>(null);
  protected readonly text = signal('');
  protected readonly plan = signal<RegistryPreview | null>(null);
  protected readonly previewedText = signal<string | null>(null);
  protected readonly busy = signal<'preview' | 'save' | null>(null);
  protected readonly error = signal('');
  protected readonly dirty = computed(() => this.original() !== null && this.text() !== this.original());
  protected readonly previewed = computed(() => this.dirty() && this.previewedText() === this.text() && !this.plan()?.applyError);
  protected readonly rows = computed(() => Math.min(Math.max(this.text().split('\n').length + 1, 14), 40));
  protected readonly badDns = computed(() => this.plan()?.dns.filter((d) => !d.ok) ?? []);

  constructor() {
    effect(() => void this.load(this.app()));
  }

  private async load(app: string): Promise<void> {
    try {
      const r = await this.api.registry(app);
      this.original.set(r.text);
      this.text.set(r.text);
      this.plan.set(null);
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    }
  }

  edit(v: string): void {
    this.text.set(v);
    this.error.set('');
  }

  discard(): void {
    this.text.set(this.original() ?? '');
    this.plan.set(null);
    this.previewedText.set(null);
  }

  async preview(): Promise<void> {
    this.busy.set('preview');
    try {
      const t = this.text();
      this.plan.set(await this.api.previewEdit(this.app(), t));
      this.previewedText.set(t);
      this.error.set('');
    } catch (e) {
      this.plan.set(null);
      this.error.set(errorText(e));
    } finally {
      this.busy.set(null);
    }
  }

  async save(): Promise<void> {
    this.busy.set('save');
    try {
      const r = await this.api.send('PATCH', `/api/apps/${encodeURIComponent(this.app())}`, { text: this.text() }, 'El cambio toca dominios: confirma con tu código TOTP.');
      if (r === undefined) return;
      this.toasts.show('ok', 'Registro guardado y aplicado', this.app());
      await this.load(this.app());
      this.saved.emit();
    } catch (e) {
      this.toasts.show('bad', 'No se pudo guardar', errorText(e));
    } finally {
      this.busy.set(null);
    }
  }
}
