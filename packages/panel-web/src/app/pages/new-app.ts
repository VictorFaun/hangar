import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText } from '../api';
import type { NewAppInput, RegistryPreview } from '../types';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';
import { ChangesList } from './detail/changes';

const NAME = /^[a-z][a-z0-9-]{0,30}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
const COMMAND = /^[A-Za-z0-9 ._:/=@+-]{1,200}$/;

interface EnvRow {
  name: string;
  domain: string;
  branch: string;
}

/** Asistente de nueva app (plan 2.2): datos, entornos y revisión con DNS y vista previa. Solo admin. */
@Component({
  selector: 'hangar-new-app',
  imports: [RouterLink, Icon, ChangesList],
  template: `
    <header class="topbar">
      <div class="titles">
        <div class="crumbs"><a routerLink="/apps">Apps</a><hangar-icon name="chevron" [size]="12" /><span>Nueva app</span></div>
        <h1>Nueva app</h1>
      </div>
    </header>

    <div class="page narrow">
      <ol class="steps">
        @for (s of stepNames; track $index) {
          <li [class.done]="$index < step()" [class.current]="$index === step()">
            <span class="num">@if ($index < step()) {<hangar-icon name="check" [size]="14" />} @else { {{ $index + 1 }} }</span>{{ s }}
          </li>
        }
      </ol>

      @switch (step()) {
        @case (0) {
          <div class="card body">
            <h2>¿Qué vas a publicar?</h2>
            <div class="types">
              <button type="button" class="type" [class.sel]="type() === 'api'" (click)="type.set('api')">
                <span class="thumb api"><hangar-icon name="code" [size]="22" /></span>
                <strong>API Node</strong>
                <span class="muted">Proceso con PM2, base MySQL, .env y migraciones.</span>
              </button>
              <button type="button" class="type" [class.sel]="type() === 'static'" (click)="type.set('static')">
                <span class="thumb static"><hangar-icon name="globe" [size]="22" /></span>
                <strong>Web estática</strong>
                <span class="muted">Angular, Ionic o cualquier build: Nginx sirve los archivos.</span>
              </button>
            </div>
            <div class="field-row">
              <label class="field">
                Nombre de la app
                <input [value]="name()" (input)="name.set($any($event.target).value.trim())" placeholder="api-tienda" spellcheck="false" autofocus />
                <span class="help">Minúsculas, números y guiones. No se puede cambiar después.</span>
              </label>
              <label class="field">
                Repositorio de GitHub
                <input [value]="repo()" (input)="repo.set($any($event.target).value.trim())" placeholder="mi-org/api-tienda" spellcheck="false" />
                <span class="help">El único repo que puede desplegar esta app.</span>
              </label>
            </div>
            @if (type() === 'api') {
              <div class="field-row">
                <label class="field">
                  Migraciones
                  <select [value]="migrations()" (change)="migrations.set($any($event.target).value)">
                    <option value="sql">Archivos SQL (migrations/*.sql)</option>
                    <option value="command">Un comando propio</option>
                    <option value="none">Sin migraciones</option>
                  </select>
                </label>
                @if (migrations() === 'command') {
                  <label class="field">
                    Comando
                    <input [value]="command()" (input)="command.set($any($event.target).value)" placeholder="npm run migrate" spellcheck="false" class="mono" />
                  </label>
                }
              </div>
            }
            @if (error()) {
              <div class="error-box">{{ error() }}</div>
            }
          </div>
        }
        @case (1) {
          <div class="card body">
            <h2>Entornos y dominios</h2>
            <p class="muted">Cada entorno tiene su dominio{{ type() === 'api' ? ', su base de datos' : '' }} y su rama. Sin rama, el entorno se despliega a mano.</p>
            <div class="envs">
              <div class="env-head"><span>Entorno</span><span>Dominio</span><span>Rama</span><span></span></div>
              @for (e of envs(); track $index) {
                <div class="env-row">
                  <input [value]="e.name" (input)="setEnv($index, 'name', $any($event.target).value)" placeholder="prod" spellcheck="false" />
                  <input [value]="e.domain" (input)="setEnv($index, 'domain', $any($event.target).value)" [placeholder]="$index === 0 ? 'api.tienda.cl' : 'qa-api.tienda.cl'" spellcheck="false" />
                  <input [value]="e.branch" (input)="setEnv($index, 'branch', $any($event.target).value)" placeholder="deploy manual" spellcheck="false" />
                  <button type="button" class="ghost sm" (click)="removeEnv($index)" [disabled]="envs().length === 1" aria-label="Quitar entorno"><hangar-icon name="x" [size]="15" /></button>
                </div>
              }
            </div>
            <button type="button" class="soft add" (click)="addEnv()" [disabled]="envs().length >= 10"><hangar-icon name="plus" />Agregar entorno</button>
            <div class="info-box"><hangar-icon name="lock" [size]="16" /><span><strong>prod</strong> queda protegido: pausar, migrar o restaurar piden confirmación extra, y el panel nunca reinicia su base.</span></div>
            @if (error()) {
              <div class="error-box">{{ error() }}</div>
            }
          </div>
        }
        @case (2) {
          @if (preview(); as p) {
            <div class="card body">
              <h2>DNS</h2>
              @if (p.dns.length === 0) {
                <p class="muted">La comprobación de DNS está apagada en este servidor (<span class="mono">dns.check: false</span>).</p>
              }
              <div class="dns">
                @for (d of p.dns; track d.domain) {
                  <div class="dns-row" [class.bad]="!d.ok">
                    <span class="dns-ic">@if (d.ok) {<hangar-icon name="check" [size]="16" />} @else {<hangar-icon name="alert" [size]="16" />}</span>
                    <span class="mono">{{ d.domain }}</span>
                    <span class="dns-val">{{ d.ok ? 'apunta a este servidor' : d.addresses.length ? 'apunta a ' + d.addresses.join(', ') : 'sin registros' }}</span>
                  </div>
                }
              </div>
              @if (badDns().length) {
                <div class="notice">
                  <hangar-icon name="dns" [size]="18" />
                  <div>
                    En tu proveedor de dominios (Namecheap, Hostinger u otro) agrega estos registros y vuelve a comprobar. Pueden tardar unos minutos en propagarse.
                    <table class="records">
                      <tr><th>Tipo</th><th>Nombre</th><th>Valor</th></tr>
                      @for (d of badDns(); track d.domain) {
                        <tr><td class="mono">A</td><td class="mono">{{ d.domain }}</td><td class="mono">{{ p.ip ?? 'IP del servidor' }}</td></tr>
                      }
                    </table>
                  </div>
                </div>
                <div><button class="secondary" (click)="check()" [disabled]="busy()">@if (busy()) {<span class="spinner"></span>} @else {<hangar-icon name="refresh" />} Volver a comprobar</button></div>
              }
            </div>

            <div class="card review">
              <div class="card-head"><h2>Se va a crear</h2><span class="hint">{{ p.changes.length }} cambios en el servidor</span></div>
              @if (p.applyError) {
                <div class="pad"><div class="error-box">{{ p.applyError }}</div></div>
              }
              <hangar-changes [changes]="p.changes" />
            </div>

            <div class="card review">
              <div class="card-head"><h2>Registro</h2><span class="hint mono">/etc/hangar/apps/{{ name() }}.yml</span></div>
              <pre class="yaml">{{ p.text }}</pre>
            </div>
            @if (error()) {
              <div class="error-box gap">{{ error() }}</div>
            }
          } @else {
            <div class="card body"><p class="loading"><span class="spinner"></span> Revisando DNS y armando la vista previa…</p></div>
          }
        }
      }

      <div class="nav">
        @if (step() > 0) {
          <button class="ghost" (click)="back()" [disabled]="busy()"><hangar-icon name="undo" [size]="15" />Atrás</button>
        } @else {
          <a routerLink="/apps" class="cancel">Cancelar</a>
        }
        <span class="grow"></span>
        @if (step() < 2) {
          <button class="primary" (click)="next()" [disabled]="busy()">
            @if (busy()) {<span class="spinner"></span>}
            Continuar
          </button>
        } @else {
          <label class="apply-now"><input type="checkbox" [checked]="applyNow()" (change)="applyNow.set($any($event.target).checked)" /> Aplicar ahora (carpetas, base, vhost y certificado)</label>
          <button class="primary" (click)="create()" [disabled]="busy() || !canCreate()" [title]="canCreate() ? '' : 'Primero los dominios deben apuntar al servidor'">
            @if (busy()) {<span class="spinner"></span>} @else {<hangar-icon name="rocket" />}
            Crear app
          </button>
        }
      </div>
    </div>
  `,
  styles: `
    .narrow { max-width: 960px; }
    .steps { list-style: none; display: flex; gap: 8px; padding: 0; margin: 0 0 18px; }
    .steps li { flex: 1; display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); color: var(--muted); font-weight: 650; }
    .steps .num { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--idle-bg); font-size: 13px; }
    .steps li.current { border-color: var(--primary); color: var(--text); }
    .steps li.current .num { background: var(--primary); color: #fff; }
    .steps li.done .num { background: var(--ok-dot); color: #fff; }
    .body { padding: 22px 24px; display: grid; gap: 18px; }
    .body p { margin: -8px 0 0; }
    .types { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .type { display: grid; justify-items: start; justify-content: start; align-content: start; gap: 6px; padding: 18px; text-align: left; white-space: normal; border-radius: 14px; border: 2px solid var(--border); box-shadow: none; }
    .type strong { font-size: 15px; }
    .type .muted { font-weight: 450; font-size: 13px; }
    .type.sel { border-color: var(--primary); background: var(--primary-soft); }
    .type:hover { border-color: var(--primary); }
    .envs { display: grid; gap: 8px; }
    .env-head, .env-row { display: grid; grid-template-columns: 150px 1fr 190px 36px; gap: 10px; align-items: center; }
    .env-head { font-size: 12.5px; font-weight: 650; color: var(--muted); }
    .add { justify-self: start; }
    .dns { display: grid; gap: 6px; }
    .dns-row { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 10px 14px; border-radius: 10px; background: var(--ok-bg); }
    .dns-row .dns-ic { color: var(--ok); }
    .dns-row.bad { background: var(--warn-bg); }
    .dns-row.bad .dns-ic { color: var(--warn); }
    .dns-val { font-size: 13px; color: var(--text-2); }
    .records { margin-top: 10px; border-collapse: collapse; background: var(--surface); border-radius: 8px; overflow: hidden; }
    .records th, .records td { text-align: left; padding: 6px 14px; border-bottom: 1px solid var(--border); font-size: 13px; }
    .records th { color: var(--muted); font-weight: 650; }
    .review { margin-top: 16px; }
    .pad { padding: 16px 20px; }
    .yaml { margin: 0; padding: 16px 20px; font: 12.5px/1.6 var(--mono); background: var(--surface-2); border-radius: 0 0 var(--radius) var(--radius); overflow: auto; }
    .gap { margin-top: 16px; }
    .nav { display: flex; align-items: center; gap: 12px; margin-top: 20px; }
    .grow { flex: 1; }
    .cancel { font-weight: 650; }
    .apply-now { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-2); }
  `,
})
export class NewAppPage {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  protected readonly stepNames = ['La app', 'Entornos', 'Revisión'];
  protected readonly step = signal(0);
  protected readonly type = signal<'api' | 'static'>('api');
  protected readonly name = signal('');
  protected readonly repo = signal('');
  protected readonly migrations = signal<'none' | 'sql' | 'command'>('sql');
  protected readonly command = signal('npm run migrate');
  protected readonly envs = signal<EnvRow[]>([
    { name: 'prod', domain: '', branch: 'main' },
    { name: 'qa', domain: '', branch: 'qa' },
  ]);
  protected readonly preview = signal<(RegistryPreview & { text: string }) | null>(null);
  protected readonly applyNow = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly badDns = computed(() => this.preview()?.dns.filter((d) => !d.ok) ?? []);
  /** Plan 2.2: sin DNS no se crea, porque el certificado fallaría (salvo que no se aplique ahora). */
  protected readonly canCreate = computed(() => !!this.preview() && !this.preview()!.applyError && (this.badDns().length === 0 || !this.applyNow()));

  private input(): NewAppInput {
    return {
      name: this.name(),
      type: this.type(),
      repo: this.repo(),
      environments: this.envs().map((e) => ({ name: e.name.trim(), domain: e.domain.trim().toLowerCase(), ...(e.branch.trim() ? { branch: e.branch.trim() } : {}) })),
      ...(this.type() === 'api' ? { migrations: this.migrations(), ...(this.migrations() === 'command' ? { migrationsCommand: this.command().trim() } : {}) } : {}),
    };
  }

  private validate(step: number): string {
    if (step === 0) {
      if (!NAME.test(this.name())) return 'El nombre debe empezar con una letra y tener solo minúsculas, números y guiones (máximo 31).';
      if (!REPO.test(this.repo())) return 'El repositorio va como owner/repo, por ejemplo mi-org/api-tienda.';
      if (this.type() === 'api' && this.migrations() === 'command' && !COMMAND.test(this.command().trim())) return 'El comando de migraciones solo puede tener letras, números, espacios y . _ : / = @ + -';
    }
    if (step === 1) {
      const seen = new Set<string>();
      for (const e of this.input().environments) {
        if (!NAME.test(e.name)) return `Revisa el nombre del entorno "${e.name}".`;
        if (seen.has(e.name)) return `El entorno ${e.name} está repetido.`;
        seen.add(e.name);
        if (!HOST.test(e.domain)) return `Revisa el dominio de ${e.name}.`;
        if (e.branch && !BRANCH.test(e.branch)) return `Revisa la rama de ${e.name}.`;
      }
    }
    return '';
  }

  setEnv(i: number, field: keyof EnvRow, value: string): void {
    this.envs.set(this.envs().map((e, j) => (j === i ? { ...e, [field]: value } : e)));
  }

  addEnv(): void {
    const used = new Set(this.envs().map((e) => e.name));
    const name = ['qa', 'demo', 'dev', 'staging'].find((n) => !used.has(n)) ?? '';
    this.envs.set([...this.envs(), { name, domain: '', branch: '' }]);
  }

  removeEnv(i: number): void {
    this.envs.set(this.envs().filter((_, j) => j !== i));
  }

  back(): void {
    this.error.set('');
    this.step.set(this.step() - 1);
  }

  async next(): Promise<void> {
    const err = this.validate(this.step());
    this.error.set(err);
    if (err) return;
    this.step.set(this.step() + 1);
    if (this.step() === 2) await this.check();
  }

  async check(): Promise<void> {
    this.busy.set(true);
    try {
      this.preview.set(await this.api.previewNew(this.input()));
      this.error.set('');
    } catch (e) {
      this.preview.set(null);
      this.error.set(errorText(e));
      this.step.set(1);
    } finally {
      this.busy.set(false);
    }
  }

  async create(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.api.act('/api/apps', { ...this.input(), apply: this.applyNow() }, `Crear ${this.name()} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.toasts.show('ok', `${this.name()} creada`, this.applyNow() ? 'Siguiente paso: hangar ci setup para conectar el repo.' : 'Aplícala cuando los DNS estén listos.');
      await this.router.navigate(['/apps', this.name()]);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
