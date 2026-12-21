import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorText } from '../api';
import { ago, when } from '../format';
import type { AppKeys, CiSetup, CiUnit } from '../types';
import { copyText, downloadText } from '../ui/clipboard';
import { Dialogs } from '../ui/dialogs';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';
import { WorkflowWizard } from './workflow-wizard';

/** Revisión de los workflows que genera esta versión de hangar (WORKFLOW_REVISION en core). */
const WORKFLOW_REVISION = 2;

/**
 * Conectar el repo de una app (solo admin, D-110): lo mismo que `hangar ci setup`, en pasos, con
 * todo listo para copiar, y las llaves de deploy propias de la app, que se muestran una sola vez.
 */
@Component({
  selector: 'hangar-connect',
  imports: [RouterLink, Icon, WorkflowWizard],
  template: `
    <header class="topbar">
      <div class="titles">
        <div class="crumbs">
          <a routerLink="/apps">Apps</a><hangar-icon name="chevron" [size]="12" /><a [routerLink]="['/apps', app()]">{{ app() }}</a><hangar-icon name="chevron" [size]="12" /><span>Conectar repo</span>
        </div>
        <h1>Conectar el repo de {{ app() }}</h1>
        <div class="sub">
          Con esto, cada push a GitHub compila la app y la despliega aquí. Son cuatro pasos: las llaves salen de aquí, lo demás se pega en GitHub y el workflow se arma con tus respuestas.
        </div>
      </div>
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
      @if (info(); as c) {
        <section class="card status" [class.ok]="state() === 'ok'" [class.warn]="state() === 'old'">
          <div class="status-row">
            <div class="status-text">
              @switch (state()) {
                @case ('ok') {
                  <span class="pill ok">Conectado</span>
                  <span>Llegó un deploy desde GitHub <strong [title]="when(c.last_deploy!.at)">{{ ago(c.last_deploy!.at) }}</strong> ({{ c.last_deploy!.ref }}).</span>
                }
                @case ('old') {
                  <span class="pill warn">Workflow antiguo</span>
                  <span>Despliega, pero con un workflow de una versión anterior. Reemplaza el archivo del paso 4.</span>
                }
                @default {
                  <span class="pill">Esperando el primer deploy</span>
                  <span>Cuando termines los pasos y hagas push, aquí aparece la conexión.</span>
                }
              }
            </div>
            <div class="status-act">
              @if (c.repo) {
                <a class="btn sm ghost" [href]="gh(c.repo, '')" target="_blank" rel="noopener noreferrer"><hangar-icon name="git" [size]="14" />{{ c.repo }}<hangar-icon name="external" [size]="12" /></a>
              }
              <button class="sm" (click)="load()" [disabled]="loading()">
                @if (loading()) {<span class="spinner"></span>} @else {<hangar-icon name="refresh" [size]="14" />}
                Comprobar
              </button>
            </div>
          </div>
        </section>

        @for (w of c.warnings; track w) {
          <div class="notice"><hangar-icon name="alert" [size]="16" /><span>{{ w }}</span></div>
        }

        <!-- 1. Llaves -->
        <section class="card step">
          <div class="card-head">
            <div class="step-title"><span class="num">1</span><h2>Llaves de deploy</h2></div>
            @if (c.keys.app.length && !generated()) {
              <span class="pill ok">creadas</span>
            }
          </div>
          <div class="pad">
            @if (generated(); as g) {
              <div class="notice once">
                <hangar-icon name="key" [size]="16" />
                <span><strong>Cópialas ahora: no se vuelven a mostrar.</strong> No quedan guardadas en el servidor. Si sales de esta página sin copiarlas, genera otras.</span>
              </div>
              @for (k of g.keys; track k.scope) {
                <div class="secret-block">
                  <div class="secret-head">
                    <div>
                      <span class="mono strong">{{ k.secret }}</span>
                      <span class="muted"> · {{ k.scope === 'protected' ? 'en el environment production del repo' : 'en los secrets del repo' }}</span>
                    </div>
                    <button class="sm" (click)="copy('key-' + k.scope, k.privateKey ?? '')"><hangar-icon [name]="copied() === 'key-' + k.scope ? 'check' : 'copy'" [size]="14" />{{ copied() === 'key-' + k.scope ? 'Copiada' : 'Copiar llave' }}</button>
                  </div>
                  <pre class="code key">{{ k.privateKey }}</pre>
                </div>
              }
            } @else if (c.keys.app.length) {
              <p class="lead">{{ app() }} ya tiene sus llaves. Si las copiaste en GitHub, sigue al paso 2. Si no las guardaste, genera otras: las actuales dejan de servir y hay que cambiar los dos secrets del repo.</p>
              <div><button (click)="keys(true)" [disabled]="busy()"><hangar-icon name="key" [size]="15" />Generar llaves nuevas</button></div>
            } @else {
              <p class="lead">Cada app tiene su propio par de llaves. Solo sirven para desplegar {{ app() }}: si una se filtra, no da acceso a nada más y se cambia sin tocar los otros repos.</p>
              <div>
                <button class="primary" (click)="keys(false)" [disabled]="busy()">
                  @if (busy()) {<span class="spinner"></span>} @else {<hangar-icon name="key" [size]="15" />}
                  Generar llaves de {{ app() }}
                </button>
              </div>
            }
          </div>
          <div class="cmdline">sudo hangar ci keys <b>{{ app() }}</b></div>
        </section>

        <!-- 2. Environments -->
        <section class="card step">
          <div class="card-head">
            <div class="step-title"><span class="num">2</span><h2>Environments en GitHub</h2></div>
            @if (c.repo) {
              <a class="head-link" [href]="gh(c.repo, '/settings/environments')" target="_blank" rel="noopener noreferrer">Abrir en GitHub <hangar-icon name="external" [size]="12" /></a>
            }
          </div>
          <div class="pad">
            <p class="lead">En el repo: <span class="path">Settings → Environments → New environment</span>.</p>
            <ul class="envs">
              @for (e of c.environments; track e.name) {
                <li>
                  <span class="mono strong">{{ e.name }}</span>
                  <span class="muted">{{ e.note }}</span>
                  @if (e.name === 'production' && !protectedEnvs().length) {
                    <span class="faint">(esta app no tiene entornos protegidos: puedes dejarlo para después)</span>
                  }
                </li>
              }
            </ul>
          </div>
        </section>

        <!-- 3. Secrets -->
        <section class="card step">
          <div class="card-head">
            <div class="step-title"><span class="num">3</span><h2>Secrets en GitHub</h2></div>
            @if (c.repo) {
              <a class="head-link" [href]="gh(c.repo, '/settings/secrets/actions')" target="_blank" rel="noopener noreferrer">Abrir en GitHub <hangar-icon name="external" [size]="12" /></a>
            }
          </div>
          <div class="pad tight">
            <p class="lead">En el repo: <span class="path">Settings → Secrets and variables → Actions → New repository secret</span>. El protegido va dentro del environment <span class="mono">production</span>.</p>
          </div>
          <table class="grid">
            <thead><tr><th>Nombre</th><th>Valor</th><th class="r"></th></tr></thead>
            <tbody>
              @for (s of c.secrets; track s.name) {
                <tr>
                  <td class="nowrap">
                    <div class="name-cell">
                      <span class="mono strong">{{ s.name }}</span>
                      <button class="ghost icon-btn" (click)="copy('n-' + s.name, s.name)" [attr.aria-label]="'Copiar el nombre ' + s.name" title="Copiar el nombre"><hangar-icon [name]="copied() === 'n-' + s.name ? 'check' : 'copy'" [size]="13" /></button>
                    </div>
                    @if (s.scope === 'production') {
                      <span class="where">environment production</span>
                    }
                  </td>
                  <td class="value-cell">
                    @if (s.value) {
                      <span class="mono value">{{ s.value }}</span>
                    } @else {
                      <span class="muted">{{ isKey(s.name) ? (generated() ? 'la llave del paso 1' : 'la llave privada del paso 1') : s.note }}</span>
                    }
                  </td>
                  <td class="r nowrap">
                    @if (s.value) {
                      <button class="sm" (click)="copy('v-' + s.name, s.value)"><hangar-icon [name]="copied() === 'v-' + s.name ? 'check' : 'copy'" [size]="14" />{{ copied() === 'v-' + s.name ? 'Copiado' : 'Copiar' }}</button>
                    } @else if (keyOf(s.name); as k) {
                      <button class="sm" (click)="copy('v-' + s.name, k)"><hangar-icon [name]="copied() === 'v-' + s.name ? 'check' : 'copy'" [size]="14" />{{ copied() === 'v-' + s.name ? 'Copiada' : 'Copiar llave' }}</button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>

        <!-- 4. Workflow: primero el asistente (D-116), después el archivo armado con sus respuestas. -->
        @for (u of c.units; track u.ref; let i = $index) {
          <section class="card step">
            <div class="card-head">
              <div class="step-title"><span class="num">4</span><h2>Workflow{{ c.units.length > 1 ? ' de ' + u.component : '' }}</h2></div>
              @if (!wizardOpen(u)) {
                <div class="head-actions">
                  <button class="sm ghost" (click)="editing.set(u.ref)"><hangar-icon name="edit" [size]="14" />Cambiar respuestas</button>
                  <button class="sm ghost" (click)="download(u.file, u.yaml)"><hangar-icon name="save" [size]="14" />Descargar</button>
                  <button class="sm" (click)="copy('y-' + i, u.yaml)"><hangar-icon [name]="copied() === 'y-' + i ? 'check' : 'copy'" [size]="14" />{{ copied() === 'y-' + i ? 'Copiado' : 'Copiar archivo' }}</button>
                </div>
              }
            </div>
            @if (wizardOpen(u)) {
              <div class="pad tight">
                <p class="lead">Responde unas preguntas sobre el repo y hangar arma el archivo <span class="mono strong">{{ u.file }}</span> con ellas. Las respuestas quedan en el registro de {{ app() }}.</p>
              </div>
              <hangar-workflow-wizard [app]="app()" [unit]="u" [cancellable]="configured(u)" (saved)="wizardDone()" (closed)="editing.set('')" />
            } @else {
              <div class="pad tight">
                <div class="answers">
                  @if (u.type === 'api') {
                    <span>Pruebas: <span class="mono">{{ u.build.test_command }}</span></span>
                  } @else if (u.build.build) {
                    <span>Compila en GitHub con <span class="mono">{{ u.build.build_command }}</span> (Node {{ u.node }})</span>
                    <span>Carpeta: <span class="mono">{{ u.build.output }}</span></span>
                  } @else {
                    <span>Sin compilar: despliega <span class="mono">{{ u.build.output }}</span> tal como está en el repo</span>
                  }
                  @if (u.build.working_directory !== '.') {
                    <span>package.json en <span class="mono">{{ u.build.working_directory }}</span></span>
                  }
                </div>
                <p class="lead">
                  Guárdalo en el repo como
                  <span class="mono strong">{{ u.file }}</span>
                  <button class="ghost icon-btn" (click)="copy('f-' + i, u.file)" aria-label="Copiar la ruta" title="Copiar la ruta"><hangar-icon [name]="copied() === 'f-' + i ? 'check' : 'copy'" [size]="13" /></button>
                  y súbelo. Es el archivo completo: no depende del repo de hangar.
                </p>
              </div>
              <pre class="code yaml">{{ u.yaml }}</pre>
              <div class="foot">
                @if (u.branches.length) {
                  <span>Despliega con push a <span class="mono">{{ u.branches.join(', ') }}</span>.</span>
                }
                @if (u.manualEnvs.length) {
                  <span>Manuales (Actions → Run workflow): <span class="mono">{{ u.manualEnvs.join(', ') }}</span>.</span>
                }
                @if (u.protectedEnvs.length) {
                  <span>Piden tu aprobación en GitHub: <span class="mono">{{ u.protectedEnvs.join(', ') }}</span>.</span>
                }
              </div>
            }
          </section>
        }

        <p class="hint end">
          Después del push, el avance se ve en
          @if (c.repo) {
            <a [href]="gh(c.repo, '/actions')" target="_blank" rel="noopener noreferrer">la pestaña Actions del repo</a>
          } @else {
            la pestaña Actions del repo
          }
          y, al terminar, en el historial de deploys de la app.
        </p>
      } @else if (!error()) {
        <div class="skeleton" style="height: 64px"></div>
        <div class="skeleton" style="height: 180px; margin-top: 16px"></div>
        <div class="skeleton" style="height: 240px; margin-top: 16px"></div>
      }
    </div>
  `,
  styles: `
    .page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; max-width: 1040px; }
    h1 { font-size: 22px; letter-spacing: -0.01em; }
    .pad { padding: 16px 20px; display: grid; gap: 12px; }
    .pad.tight { padding-bottom: 12px; }
    .lead { margin: 0; color: var(--text-2); max-width: 75ch; }
    .strong { font-weight: 650; }
    .path { font-weight: 560; color: var(--text); }
    .status { padding: 14px 16px; }
    .status.ok { border-color: color-mix(in srgb, var(--ok-dot) 40%, var(--border)); }
    .status.warn { border-color: color-mix(in srgb, var(--warn-dot) 50%, var(--border)); background: var(--warn-bg); }
    .status-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
    .status-text { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 260px; flex-wrap: wrap; color: var(--text-2); }
    .status-act { display: flex; gap: 8px; flex-wrap: wrap; }
    .step-title { display: flex; align-items: center; gap: 10px; }
    .num { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--border-strong); font: 600 12px/1 var(--mono); color: var(--text-2); flex: none; }
    .head-link { font-size: 12.5px; display: inline-flex; align-items: center; gap: 4px; }
    .head-actions { display: flex; gap: 6px; }
    .envs { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
    .envs li { display: flex; gap: 10px; flex-wrap: wrap; align-items: baseline; }
    .name-cell { display: flex; align-items: center; gap: 2px; }
    .where { display: block; font-size: 12px; color: var(--warn); margin-top: 2px; }
    .value-cell { max-width: 420px; }
    .value { display: block; overflow-wrap: anywhere; font-size: 12.5px; color: var(--text-2); }
    .code { margin: 0; padding: 12px 16px; background: var(--surface-2); border-top: 1px solid var(--border); font: 12.5px/1.55 var(--mono); overflow: auto; white-space: pre; color: var(--text-2); }
    .code.yaml { max-height: 420px; border-bottom: 1px solid var(--border); }
    .code.key { border: 1px solid var(--border); border-radius: var(--radius-sm); max-height: 220px; font-size: 12px; }
    .secret-block { display: grid; gap: 8px; }
    .secret-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .notice.once { margin: 0; }
    .foot { display: flex; flex-wrap: wrap; gap: 6px 18px; padding: 10px 16px; font-size: 12.5px; color: var(--muted); }
    .end { margin: 0 2px; color: var(--muted); font-size: 13px; }
    .icon-btn { padding: 4px; height: auto; }
    .answers { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 13px; color: var(--text-2); }
    @media (max-width: 720px) {
      /* En el celular cada secret es un bloque: nombre y botón arriba, valor abajo. */
      .grid thead { display: none; }
      .grid tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--border); }
      .grid tr:last-child { border-bottom: 0; }
      .grid td { border-bottom: 0; }
      .grid td.value-cell { grid-column: 1 / -1; order: 3; padding-top: 0; max-width: none; }
      .grid td.r { order: 2; }
      .card-head { flex-wrap: wrap; }
    }
  `,
})
export class ConnectPage {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  protected readonly ago = ago;
  protected readonly when = when;

  readonly app = input.required<string>();
  protected readonly info = signal<CiSetup | null>(null);
  protected readonly error = signal('');
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);
  protected readonly generated = signal<AppKeys | null>(null);
  protected readonly copied = signal('');
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly state = computed(() => {
    const d = this.info()?.last_deploy;
    if (!d) return 'waiting';
    return d.revision < WORKFLOW_REVISION ? 'old' : 'ok';
  });
  /** Unidad con el asistente abierto a pedido ("Cambiar respuestas"). */
  protected readonly editing = signal('');

  /** El asistente ya se respondió para esta unidad (hay sección ci: en el registro). */
  protected configured(u: CiUnit): boolean {
    return Object.keys(u.ci ?? {}).length > 0;
  }

  protected wizardOpen(u: CiUnit): boolean {
    return this.editing() === u.ref || !this.configured(u);
  }

  protected async wizardDone(): Promise<void> {
    this.editing.set('');
    await this.load();
  }

  protected readonly protectedEnvs = computed(() => (this.info()?.units ?? []).flatMap((u) => u.protectedEnvs));

  constructor() {
    effect(() => {
      this.app();
      untracked(() => {
        this.info.set(null);
        this.generated.set(null);
        void this.load();
      });
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.info.set(await this.api.connect(this.app()));
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected gh(repo: string, page: string): string {
    return `https://github.com/${repo.split('/').map(encodeURIComponent).join('/')}${page}`;
  }

  protected isKey(name: string): boolean {
    return /_DEPLOY_KEY(_PROTECTED)?$/.test(name);
  }

  /** La llave recién generada que va en ese secret, si la hay. */
  protected keyOf(name: string): string | undefined {
    const g = this.generated();
    return g?.keys.find((k) => k.secret === name)?.privateKey;
  }

  async copy(id: string, text: string): Promise<void> {
    if (await copyText(text)) {
      this.copied.set(id);
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => this.copied.set(''), 1800);
    } else {
      this.toasts.show('bad', 'No se pudo copiar', 'Selecciona el texto y cópialo a mano.');
    }
  }

  download(file: string, text: string): void {
    downloadText(file.split('/').pop() ?? 'deploy.yml', text);
  }

  async keys(replace: boolean): Promise<void> {
    const app = this.app();
    if (replace) {
      const ok = await this.dialogs.confirm({
        title: `Llaves nuevas para ${app}`,
        body: `Las llaves actuales de ${app} dejan de servir al instante: sus deploys fallan hasta que cambies los dos secrets del repo. Las demás apps no se enteran.`,
        detail: `hangar ci keys ${app} --yes`,
        confirmText: 'Generar llaves nuevas',
        typeToConfirm: app,
        danger: true,
        icon: 'key',
      });
      if (!ok) return;
    }
    this.busy.set(true);
    try {
      const r = await this.api.act<{ result: AppKeys }>(`/api/apps/${encodeURIComponent(app)}/keys`, replace ? { confirm: app } : {}, `Generar las llaves de ${app} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.generated.set(r.result);
      const info = this.info();
      if (info) this.info.set({ ...info, keys: { ...info.keys, app: ['standard', 'protected'] } });
    } catch (e) {
      this.toasts.show('bad', 'No se pudieron generar las llaves', errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
