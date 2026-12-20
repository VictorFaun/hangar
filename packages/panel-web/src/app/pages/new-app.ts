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
const BRANCH = /^(?!-)[A-Za-z0-9._/-]{1,100}$/;
const COMMAND = /^[A-Za-z0-9 ._:/=@+-]{1,200}$/;
const DATABASE = /^[a-z][a-z0-9_]{0,63}$/;

interface EnvRow {
  name: string;
  domain: string;
  /** Solo proyectos con la API en su propio dominio; vacío: api.<dominio de la web>. */
  api: string;
  branch: string;
  /** Base de datos; vacío: la de por defecto (D-102: si ya existe, hangar pide otra). */
  db: string;
}

/** Igual que defaultApiDomain de core: api.tienda.cl en prod y qa-api.tienda.cl para qa.tienda.cl. */
/** Igual que defaultDatabase de core: el nombre con _ y, fuera de prod, el entorno como sufijo. */
function defaultDatabaseFor(app: string, env: string): string {
  const base = (app || 'app').replaceAll('-', '_');
  return env === 'prod' || !env ? base : `${base}_${env.replaceAll('-', '_')}`;
}

function apiDomainFor(webDomain: string, env: string): string {
  if (!webDomain) return env === 'prod' || !env ? 'api.tienda.cl' : `${env}-api.tienda.cl`;
  const web = webDomain.replace(/^www\./, '');
  if (env !== 'prod' && web.startsWith(`${env}.`)) return `${env}-api.${web.slice(env.length + 1)}`;
  return `api.${web}`;
}

/** Asistente de nueva app o proyecto web + API (plan 2.2): datos, entornos y revisión con DNS y vista previa. Solo admin. */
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

    <div class="page narrow phone">
      <div class="desk-only"><hangar-icon name="monitor" [size]="18" /><span><strong>Crear una app o un proyecto</strong> se hace desde un computador: el asistente revisa dominios, DNS y el registro completo. <a routerLink="/apps">Volver a Apps</a></span></div>
    </div>
    <div class="page narrow desk">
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
              <button type="button" class="type" [class.sel]="type() === 'project'" (click)="type.set('project')">
                <span class="thumb project"><hangar-icon name="layers" [size]="22" /></span>
                <strong>Proyecto web + API</strong>
                <span class="muted">Una web y su API que se despliegan juntas; la web recibe la URL de la API.</span>
              </button>
            </div>
            <div class="field-row">
              <label class="field">
                {{ project() ? 'Nombre del proyecto' : 'Nombre de la app' }}
                <input [value]="name()" (input)="name.set($any($event.target).value.trim())" [placeholder]="project() ? 'tienda' : 'api-tienda'" spellcheck="false" autofocus />
                <span class="help">Minúsculas, números y guiones. No se puede cambiar después.</span>
              </label>
              <label class="field">
                {{ project() ? 'Repositorio de la API' : 'Repositorio de GitHub' }}
                <input [value]="repo()" (input)="repo.set($any($event.target).value.trim())" placeholder="mi-org/api-tienda" spellcheck="false" />
                <span class="help">{{ project() ? 'El único repo que puede desplegar la API.' : 'El único repo que puede desplegar esta app.' }}</span>
              </label>
            </div>
            @if (project()) {
              <div class="field-row">
                <label class="field">
                  Repositorio de la web
                  <input [value]="webRepo()" (input)="webRepo.set($any($event.target).value.trim())" [placeholder]="repo() || 'mi-org/web-tienda'" spellcheck="false" />
                  <span class="help">Vacío: el mismo repo de la API (monorepo).</span>
                </label>
                <div class="field">
                  ¿Dónde responde la API?
                  <div class="segmented routing">
                    <button type="button" [class.active]="routing() === 'subdomains'" (click)="routing.set('subdomains')">En su propio dominio</button>
                    <button type="button" [class.active]="routing() === 'same-domain'" (click)="routing.set('same-domain')">Bajo /api de la web</button>
                  </div>
                  <span class="help">{{ routing() === 'subdomains' ? 'Por ejemplo tienda.cl y api.tienda.cl, con CORS ya configurado.' : 'Un solo dominio: tienda.cl para la web y tienda.cl/api para la API.' }}</span>
                </div>
              </div>
            }
            @if (type() !== 'static') {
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
            <p class="muted">
              @if (project()) {
                Cada entorno tiene el dominio de la web{{ apiOwnDomain() ? ' y el de la API' : '' }}, su base de datos y su rama. Sin rama, el entorno se despliega a mano. Si la base ya existe en el servidor, hangar te pide otro nombre.
              } @else {
                Cada entorno tiene su dominio{{ type() === 'api' ? ', su base de datos' : '' }} y su rama. Sin rama, el entorno se despliega a mano.{{ hasDb() ? ' Si la base ya existe en el servidor, hangar te pide otro nombre.' : '' }}
              }
            </p>
            <div class="envs" [class.with-api]="apiOwnDomain()" [class.with-db]="hasDb()">
              <div class="env-head">
                <span>Entorno</span><span>{{ project() ? 'Web' : 'Dominio' }}</span>
                @if (apiOwnDomain()) {<span>API</span>}
                @if (hasDb()) {<span>Base de datos</span>}
                <span>Rama</span><span></span>
              </div>
              @for (e of envs(); track $index) {
                <div class="env-row">
                  <input [value]="e.name" (input)="setEnv($index, 'name', $any($event.target).value)" placeholder="prod" spellcheck="false" />
                  <input [value]="e.domain" (input)="setEnv($index, 'domain', $any($event.target).value)" [placeholder]="domainHint($index)" spellcheck="false" />
                  @if (apiOwnDomain()) {
                    <input [value]="e.api" (input)="setEnv($index, 'api', $any($event.target).value)" [placeholder]="apiFor(e.domain, e.name)" spellcheck="false" />
                  }
                  @if (hasDb()) {
                    <input [value]="e.db" (input)="setEnv($index, 'db', $any($event.target).value)" [placeholder]="dbFor(e.name)" spellcheck="false" aria-label="Base de datos" />
                  }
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
            {{ project() ? 'Crear proyecto' : 'Crear app' }}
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
    .types { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
    .routing { display: flex; margin-top: 2px; }
    .routing button { flex: 1; }
    .type { display: grid; justify-items: start; justify-content: start; align-content: start; gap: 6px; padding: 18px; text-align: left; white-space: normal; border-radius: 14px; border: 2px solid var(--border); box-shadow: none; }
    .type strong { font-size: 15px; }
    .type .muted { font-weight: 450; font-size: 13px; }
    .type.sel { border-color: var(--primary); background: var(--primary-soft); }
    .type:hover { border-color: var(--primary); }
    .envs { display: grid; gap: 8px; }
    .env-head, .env-row { display: grid; grid-template-columns: 150px 1fr 190px 36px; gap: 10px; align-items: center; }
    .with-api .env-head, .with-api .env-row { grid-template-columns: 120px 1fr 1fr 150px 36px; }
    .with-db .env-head, .with-db .env-row { grid-template-columns: 110px 1fr 170px 150px 36px; }
    .with-api.with-db .env-head, .with-api.with-db .env-row { grid-template-columns: 96px 1fr 1fr 150px 120px 36px; }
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
  protected readonly type = signal<'api' | 'static' | 'project'>('api');
  protected readonly project = computed(() => this.type() === 'project');
  protected readonly routing = signal<'subdomains' | 'same-domain'>('subdomains');
  /** Proyecto con la API en su propio dominio: el entorno pide dos dominios. */
  protected readonly apiOwnDomain = computed(() => this.project() && this.routing() === 'subdomains');
  /** API o proyecto: cada entorno tiene base de datos. */
  protected readonly hasDb = computed(() => this.type() !== 'static');
  protected readonly name = signal('');
  protected readonly repo = signal('');
  protected readonly webRepo = signal('');
  protected readonly migrations = signal<'none' | 'sql' | 'command'>('sql');
  protected readonly command = signal('npm run migrate');
  protected readonly envs = signal<EnvRow[]>([
    { name: 'prod', domain: '', api: '', branch: 'main', db: '' },
    { name: 'qa', domain: '', api: '', branch: 'qa', db: '' },
  ]);
  protected readonly preview = signal<(RegistryPreview & { text: string }) | null>(null);
  protected readonly applyNow = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly badDns = computed(() => this.preview()?.dns.filter((d) => !d.ok) ?? []);
  /** Plan 2.2: sin DNS no se crea, porque el certificado fallaría (salvo que no se aplique ahora). */
  protected readonly canCreate = computed(() => !!this.preview() && !this.preview()!.applyError && (this.badDns().length === 0 || !this.applyNow()));

  private input(): NewAppInput {
    const project = this.project();
    const web = this.webRepo();
    return {
      name: this.name(),
      type: this.type(),
      repo: this.repo(),
      ...(project && web && web !== this.repo() ? { webRepo: web } : {}),
      ...(project ? { routing: this.routing() } : {}),
      environments: this.envs().map((e) => {
        const api = e.api.trim().toLowerCase();
        const db = e.db.trim().toLowerCase();
        return {
          name: e.name.trim(),
          domain: e.domain.trim().toLowerCase(),
          ...(this.apiOwnDomain() && api ? { apiDomain: api } : {}),
          ...(this.hasDb() && db ? { database: db } : {}),
          ...(e.branch.trim() ? { branch: e.branch.trim() } : {}),
        };
      }),
      ...(this.type() !== 'static' ? { migrations: this.migrations(), ...(this.migrations() === 'command' ? { migrationsCommand: this.command().trim() } : {}) } : {}),
    };
  }

  protected domainHint(i: number): string {
    if (this.project()) return i === 0 ? 'tienda.cl' : 'qa.tienda.cl';
    return i === 0 ? 'api.tienda.cl' : 'qa-api.tienda.cl';
  }

  protected dbFor(env: string): string {
    return defaultDatabaseFor(this.name().trim(), env.trim());
  }

  protected apiFor(web: string, env: string): string {
    return apiDomainFor(web.trim().toLowerCase(), env.trim());
  }

  private validate(step: number): string {
    if (step === 0) {
      if (!NAME.test(this.name())) return 'El nombre debe empezar con una letra y tener solo minúsculas, números y guiones (máximo 31).';
      if (!REPO.test(this.repo())) return 'El repositorio va como owner/repo, por ejemplo mi-org/api-tienda.';
      if (this.project() && this.webRepo() && !REPO.test(this.webRepo())) return 'El repositorio de la web va como owner/repo, por ejemplo mi-org/web-tienda.';
      if (this.type() !== 'static' && this.migrations() === 'command' && !COMMAND.test(this.command().trim())) return 'El comando de migraciones solo puede tener letras, números, espacios y . _ : / = @ + -';
    }
    if (step === 1) {
      const seen = new Set<string>();
      for (const e of this.input().environments) {
        if (!NAME.test(e.name)) return `Revisa el nombre del entorno "${e.name}".`;
        if (seen.has(e.name)) return `El entorno ${e.name} está repetido.`;
        seen.add(e.name);
        if (!HOST.test(e.domain)) return `Revisa el dominio ${this.project() ? 'de la web ' : ''}de ${e.name}.`;
        if (e.apiDomain !== undefined && !HOST.test(e.apiDomain)) return `Revisa el dominio de la API de ${e.name}.`;
        if (this.apiOwnDomain() && (e.apiDomain ?? apiDomainFor(e.domain, e.name)) === e.domain) return `En ${e.name} la web y la API necesitan dominios distintos.`;
        if (e.branch && !BRANCH.test(e.branch)) return `Revisa la rama de ${e.name}.`;
        if (e.database !== undefined && !DATABASE.test(e.database)) return `La base de ${e.name} solo puede tener minúsculas, números y _, y empezar con una letra.`;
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
    this.envs.set([...this.envs(), { name, domain: '', api: '', branch: '', db: '' }]);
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
      this.toasts.show('ok', `${this.name()} ${this.project() ? 'creado' : 'creada'}`, this.applyNow() ? 'Siguiente paso: conectar su repo de GitHub.' : 'Aplícala cuando los DNS estén listos; después conecta su repo.');
      await this.router.navigate(this.applyNow() ? ['/apps', this.name(), 'conectar'] : ['/apps', this.name()]);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
