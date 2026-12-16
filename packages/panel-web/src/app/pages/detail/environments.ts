import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Api, errorText } from '../../api';
import { Dialogs } from '../../ui/dialogs';
import { Icon } from '../../ui/icon';
import { Toasts } from '../../ui/toasts';

const NAME = /^[a-z][a-z0-9-]{0,30}$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;

interface EnvInfo {
  env: string;
  units: { component?: string; domain?: string }[];
}

interface DryRun {
  refs: string[];
  from: string;
  copiedKeys: string[];
}

/** Entornos de la app: crear (con revisión previa), quitar, y eliminar la app entera. Solo admin. */
@Component({
  selector: 'hangar-environments',
  imports: [Icon],
  template: `
    <div class="card">
      <div class="card-head">
        <div>
          <h2>Entornos</h2>
          <span class="hint">Cada entorno tiene su dominio, su base y su carpeta. Quitarlo deja un respaldo.</span>
        </div>
        <button class="primary" (click)="openForm()" [disabled]="formOpen()"><hangar-icon name="plus" />Nuevo entorno</button>
      </div>

      @if (formOpen()) {
        <form class="form" (submit)="$event.preventDefault(); review()">
          <div class="field-row">
            <label class="field">
              Nombre
              <input [value]="name()" (input)="name.set($any($event.target).value.trim()); dry.set(null)" placeholder="demo" spellcheck="false" />
              <span class="help">Minúsculas, números y guiones.</span>
            </label>
            <label class="field">
              Copiar la configuración de
              <select [value]="from()" (change)="from.set($any($event.target).value); dry.set(null)">
                @for (e of envs(); track e.env) {
                  <option [value]="e.env">{{ e.env }}</option>
                }
              </select>
            </label>
            <label class="field">
              Rama (opcional)
              <input [value]="branch()" (input)="branch.set($any($event.target).value.trim()); dry.set(null)" placeholder="sin rama: deploy manual" spellcheck="false" />
            </label>
          </div>
          <div class="field-row">
            @for (c of components(); track c) {
              <label class="field">
                Dominio{{ c ? ' de ' + c : '' }}
                <input [value]="domains()[c] ?? ''" (input)="setDomain(c, $any($event.target).value)" [placeholder]="suggest(c)" spellcheck="false" />
              </label>
            }
          </div>
          <label class="check">
            <input type="checkbox" [checked]="copyData()" (change)="copyData.set($any($event.target).checked); dry.set(null)" />
            Copiar los datos de {{ from() }} (anonimizados con <span class="mono">data.sanitize</span>)
          </label>
          @if (formError()) {
            <div class="error-box">{{ formError() }}</div>
          }
          @if (dry(); as d) {
            <div class="ok-box">
              <hangar-icon name="check" [size]="16" />
              <div>
                Se crea <strong>{{ d.refs.join(', ') }}</strong> con la configuración de {{ d.from }}, y luego hangar lo aplica (carpetas, base, vhost y certificado).
                @if (d.copiedKeys.length) {
                  <br />Variables que se copian sin valor (complétalas en Variables): <span class="mono">{{ d.copiedKeys.join(', ') }}</span>
                }
              </div>
            </div>
          }
          <div class="form-actions">
            <button type="button" class="ghost" (click)="formOpen.set(false)">Cancelar</button>
            @if (!dry()) {
              <button type="submit" class="secondary" [disabled]="busy()">
                @if (busy()) {<span class="spinner"></span>}
                Revisar
              </button>
            } @else {
              <button type="button" class="primary" (click)="create()" [disabled]="busy()">
                @if (busy()) {<span class="spinner"></span>} @else {<hangar-icon name="plus" />}
                Crear entorno
              </button>
            }
          </div>
        </form>
      }

      <table class="grid">
        <thead><tr><th>Entorno</th><th>Dominio</th><th class="r"></th></tr></thead>
        <tbody>
          @for (e of envs(); track e.env) {
            <tr>
              <td><span class="tag env-{{ e.env }}">{{ e.env }}</span></td>
              <td>
                @for (u of e.units; track u.component) {
                  <div class="dom">@if (u.component) {<span class="comp">{{ u.component }}</span>}{{ u.domain }}</div>
                }
              </td>
              <td class="r">
                <button class="sm danger-ghost" (click)="removeEnv(e)" [disabled]="busy() || envs().length === 1" [title]="envs().length === 1 ? 'Es el único entorno: elimina la app' : ''">
                  <hangar-icon name="trash" [size]="14" />Quitar
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>

    <div class="card danger-zone">
      <div class="card-head"><h2>Eliminar {{ app() }}</h2></div>
      <div class="dz">
        <p>Quita todos los entornos, vhosts, procesos y bases de la app. Antes, hangar respalda las bases y el .env en <span class="mono">/var/backups/hangar/removed/</span>. Pide escribir el nombre y tu código TOTP.</p>
        <button class="danger" (click)="removeApp()" [disabled]="busy()"><hangar-icon name="trash" />Eliminar app</button>
      </div>
    </div>
  `,
  styles: `
    .card-head h2 { margin-bottom: 2px; }
    .form { display: grid; gap: 16px; padding: 18px 20px; background: var(--surface-2); border-bottom: 1px solid var(--border); }
    .check { display: flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--text-2); }
    .form-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .dom { display: flex; gap: 8px; align-items: center; }
    .comp { font-weight: 650; color: var(--muted); min-width: 34px; }
    .danger-zone { margin-top: 16px; }
    .dz { display: flex; align-items: center; gap: 20px; padding: 16px 20px; }
    .dz p { margin: 0; flex: 1; color: var(--text-2); font-size: 13.5px; }
  `,
})
export class EnvironmentsPanel {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  readonly app = input.required<string>();
  readonly envs = input.required<EnvInfo[]>();
  readonly changed = output<string | null>();

  protected readonly formOpen = signal(false);
  protected readonly name = signal('');
  protected readonly from = signal('prod');
  protected readonly branch = signal('');
  protected readonly domains = signal<Record<string, string>>({});
  protected readonly copyData = signal(false);
  protected readonly dry = signal<DryRun | null>(null);
  protected readonly busy = signal(false);
  protected readonly formError = signal('');
  /** Componentes ('' si la app no es un proyecto). */
  protected readonly components = computed(() => {
    const comps = this.envs()[0]?.units.map((u) => u.component ?? '') ?? [''];
    return comps.length ? comps : [''];
  });

  constructor() {
    effect(() => {
      const names = this.envs().map((e) => e.env);
      if (!names.includes(this.from())) this.from.set(names.includes('prod') ? 'prod' : (names[0] ?? ''));
    });
  }

  openForm(): void {
    this.name.set('');
    this.branch.set('');
    this.domains.set({});
    this.copyData.set(false);
    this.dry.set(null);
    this.formError.set('');
    this.formOpen.set(true);
  }

  setDomain(c: string, v: string): void {
    this.domains.set({ ...this.domains(), [c]: v.trim().toLowerCase() });
    this.dry.set(null);
  }

  /** Dominio sugerido: el del entorno de origen con el nombre nuevo delante. */
  suggest(c: string): string {
    const src = this.envs().find((e) => e.env === this.from())?.units.find((u) => (u.component ?? '') === c)?.domain ?? '';
    const n = this.name() || 'nuevo';
    return src ? `${n}.${src.replace(/^(qa|dev|demo)[.-]/, '')}` : '';
  }

  private body(dryRun: boolean): object {
    const doms = this.components()
      .map((c) => ({ c, d: this.domains()[c] || this.suggest(c) }))
      .map(({ c, d }) => (c ? `${c}=${d}` : d));
    return { name: this.name(), from: this.from(), domains: doms, ...(this.branch() ? { branch: this.branch() } : {}), ...(this.copyData() ? { copyData: true } : {}), dryRun };
  }

  private validate(): string {
    if (!NAME.test(this.name())) return 'El nombre debe empezar con una letra y tener solo minúsculas, números y guiones.';
    if (this.envs().some((e) => e.env === this.name())) return `${this.app()} ya tiene el entorno ${this.name()}.`;
    if (this.branch() && !BRANCH.test(this.branch())) return 'La rama tiene caracteres no válidos.';
    for (const c of this.components()) if (!HOST.test(this.domains()[c] || this.suggest(c))) return `Revisa el dominio${c ? ' de ' + c : ''}.`;
    return '';
  }

  async review(): Promise<void> {
    const err = this.validate();
    this.formError.set(err);
    if (err) return;
    this.busy.set(true);
    try {
      const r = await this.api.act<{ result: DryRun }>(`/api/apps/${encodeURIComponent(this.app())}/environments`, this.body(true));
      if (r) this.dry.set(r.result);
    } catch (e) {
      this.formError.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  async create(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.api.act<{ result: { applyError?: string } }>(`/api/apps/${encodeURIComponent(this.app())}/environments`, this.body(false), `Crear ${this.app()}@${this.name()} necesita tu código TOTP.`);
      if (!r) return;
      if (r.result.applyError) this.toasts.show('bad', `Entorno ${this.name()} creado, pero no se pudo aplicar`, r.result.applyError);
      else this.toasts.show('ok', `Entorno ${this.name()} listo`, 'Ya puede recibir deploys.');
      this.formOpen.set(false);
      this.changed.emit(this.name());
    } catch (e) {
      this.formError.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  async removeEnv(e: EnvInfo): Promise<void> {
    const ref = `${this.app()}@${e.env}`;
    const ok = await this.dialogs.confirm({
      title: `Quitar ${ref}`,
      body: 'Detiene el entorno y quita su vhost, su carpeta y su base. Antes, hangar respalda la base y el .env. Pide tu código TOTP.',
      detail: `hangar env remove ${ref}`,
      confirmText: 'Quitar entorno',
      danger: true,
      icon: 'trash',
      typeToConfirm: this.app(),
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      const r = await this.api.send<{ result: { backups: string[] } }>('DELETE', `/api/apps/${encodeURIComponent(this.app())}/${encodeURIComponent(e.env)}`, { confirm: this.app() }, `Quitar ${ref} necesita tu código TOTP.`);
      if (!r) return;
      this.toasts.show('ok', `${ref} quitado`, r.result.backups.length ? `Respaldo: ${r.result.backups[0]}` : '');
      this.changed.emit(null);
    } catch (err) {
      this.toasts.show('bad', 'No se pudo quitar', errorText(err));
    } finally {
      this.busy.set(false);
    }
  }

  async removeApp(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `Eliminar ${this.app()}`,
      body: `Quita ${this.envs().length} ${this.envs().length === 1 ? 'entorno' : 'entornos'} con sus vhosts, procesos y bases. Antes, hangar los respalda. Esto no se puede deshacer desde el panel.`,
      detail: `hangar remove ${this.app()} --confirm ${this.app()}`,
      confirmText: 'Eliminar app',
      danger: true,
      icon: 'trash',
      typeToConfirm: this.app(),
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      const r = await this.api.send('DELETE', `/api/apps/${encodeURIComponent(this.app())}`, { confirm: this.app() }, `Eliminar ${this.app()} necesita tu código TOTP.`);
      if (!r) return;
      this.toasts.show('ok', `${this.app()} eliminada`, 'Los respaldos quedaron en /var/backups/hangar/removed/.');
      await this.router.navigate(['/apps']);
    } catch (err) {
      this.toasts.show('bad', 'No se pudo eliminar', errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
