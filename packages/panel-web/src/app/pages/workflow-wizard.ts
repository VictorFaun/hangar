import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Api, errorText } from '../api';
import type { CiUnit, CiValues } from '../types';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';

type Preset = 'vite' | 'angular' | 'ionic' | 'cra' | 'other';

interface PresetInfo {
  id: Preset;
  title: string;
  note: string;
  output: string;
}

const PRESETS: PresetInfo[] = [
  { id: 'vite', title: 'Vite', note: 'React, Vue, Svelte o Astro con Vite', output: 'dist' },
  { id: 'angular', title: 'Angular', note: 'Angular 17 o más nuevo', output: 'dist/<proyecto>/browser' },
  { id: 'ionic', title: 'Ionic', note: 'Ionic con Angular, React o Vue', output: 'www' },
  { id: 'cra', title: 'Create React App', note: 'react-scripts', output: 'build' },
  { id: 'other', title: 'Otro', note: 'Indicas tú la carpeta', output: '' },
];

const PATH_RE = /^(\.|(?!.*\.\.)[A-Za-z0-9_@-][A-Za-z0-9._@/-]{0,199})$/;
const COMMAND_RE = /^(?!.*\$\{\{)[^\r\n]{1,500}$/;
const BRANCH_RE = /^(?!-)[A-Za-z0-9._/-]{1,100}$/;
const NODE_VERSIONS = ['20', '22', '24'];

function presetOf(output: string): Preset | '' {
  if (output === 'dist') return 'vite';
  if (output === 'www') return 'ionic';
  if (output === 'build') return 'cra';
  if (/^dist\/[^/]+\/browser$/.test(output)) return 'angular';
  return output ? 'other' : '';
}

/** Comillas simples para mostrar el comando equivalente cuando un valor tiene espacios. */
function arg(v: string): string {
  return /^[A-Za-z0-9._/@=:-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`;
}

/**
 * Asistente del workflow (D-116): pregunta la rama de cada entorno y cómo se compila la unidad,
 * guarda las respuestas en el registro (`hangar ci config`) y el archivo se arma con ellas.
 */
@Component({
  selector: 'hangar-workflow-wizard',
  imports: [Icon],
  template: `
    <ol class="wsteps" aria-label="Pasos">
      @for (s of stepNames(); track $index) {
        <li [class.done]="$index < step()" [class.current]="$index === step()">
          <button type="button" class="ghost" [disabled]="$index > step()" (click)="step.set($index)">
            <span class="n">@if ($index < step()) {<hangar-icon name="check" [size]="12" />} @else { {{ $index + 1 }} }</span>{{ s }}
          </button>
        </li>
      }
    </ol>

    @switch (step()) {
      @case (0) {
        <div class="q">
          <h3>¿Desde qué rama despliega cada entorno?</h3>
          <p class="help">Un push a esa rama despliega en ese entorno. Usa el nombre exacto de la rama en GitHub.</p>
          <div class="envs">
            @for (e of unit().envs; track e.env) {
              <label class="env">
                <span class="env-name">
                  <span class="mono strong">{{ e.env }}</span>
                  @if (e.protected) {<span class="pill warn">pide tu aprobación</span>}
                  @if (e.deploy === 'manual') {<span class="pill">manual</span>}
                </span>
                <input class="mono" [value]="branches()[e.env] ?? ''" (input)="setBranch(e.env, $any($event.target).value)" placeholder="sin rama" spellcheck="false" autocomplete="off" [attr.aria-invalid]="!branchOk(e.env)" />
                @if (!branchOk(e.env)) {
                  <span class="err">Solo letras, números, punto, guion, guion bajo y /.</span>
                } @else if (e.deploy === 'manual') {
                  <span class="help">No despliega con push: se lanza en GitHub con Actions → Run workflow.</span>
                }
              </label>
            }
          </div>
          @if (sameBranch(); as b) {
            <div class="notice"><hangar-icon name="alert" [size]="16" /><span>La rama <span class="mono">{{ b }}</span> está en más de un entorno: un push despliega en todos ellos.</span></div>
          }
        </div>
      }
      @case (1) {
        @if (isApi()) {
          <div class="q">
            <h3>¿Cómo se prueba la API antes de desplegar?</h3>
            <p class="help">GitHub instala las dependencias, corre este comando y, si falla, no despliega. La API se compila en el servidor.</p>
            <label class="field">
              Comando de pruebas
              <input class="mono" [value]="testCommand()" (input)="testCommand.set($any($event.target).value)" spellcheck="false" autocomplete="off" />
              <span class="help">Por defecto <span class="mono">npm test --if-present</span>: si el package.json no tiene "test", sigue sin probar.</span>
              @if (!commandOk(testCommand())) {<span class="err">Un comando de una línea, sin "$&#123;&#123;".</span>}
            </label>
            <label class="field">
              Carpeta del package.json
              <input class="mono" [value]="workDir()" (input)="workDir.set($any($event.target).value)" spellcheck="false" autocomplete="off" />
              <span class="help"><span class="mono">.</span> si está en la raíz del repo; si no, la carpeta (por ejemplo <span class="mono">api</span>).</span>
              @if (!pathOk(workDir())) {<span class="err">Una carpeta relativa al repo, sin "..".</span>}
            </label>
            <p class="help">Versión de Node: <span class="mono">{{ unit().node }}</span>. En una API es también la del servidor: se cambia en el registro.</p>
          </div>
        } @else {
          <div class="q">
            <h3>¿Con qué está hecha la web?</h3>
            <div class="presets" role="radiogroup" aria-label="Tipo de proyecto">
              @for (p of presets; track p.id) {
                <button type="button" role="radio" class="preset" [class.chosen]="preset() === p.id" [attr.aria-checked]="preset() === p.id" (click)="choose(p)">
                  <strong>{{ p.title }}</strong>
                  <span class="muted">{{ p.note }}</span>
                  @if (p.output) {<span class="mono faint">{{ p.output }}</span>}
                </button>
              }
            </div>
          </div>
          @if (preset()) {
            <div class="q">
              <h3>¿Dónde se compila?</h3>
              <div class="segmented" role="radiogroup" aria-label="Dónde se compila">
                <button type="button" role="radio" [class.active]="build()" [attr.aria-checked]="build()" (click)="build.set(true)">En GitHub (recomendado)</button>
                <button type="button" role="radio" [class.active]="!build()" [attr.aria-checked]="!build()" (click)="build.set(false)">Ya viene compilada en el repo</button>
              </div>
              <div class="fields">
                @if (build()) {
                  <label class="field">
                    Comando de build
                    <input class="mono" [value]="buildCommand()" (input)="buildCommand.set($any($event.target).value)" spellcheck="false" autocomplete="off" />
                    <span class="help">El script de package.json que compila (por ejemplo <span class="mono">npm run build</span>).</span>
                    @if (!commandOk(buildCommand())) {<span class="err">Un comando de una línea, sin "$&#123;&#123;".</span>}
                  </label>
                }
                <label class="field">
                  Carpeta resultante
                  <input class="mono" [value]="outDir()" (input)="outDir.set($any($event.target).value)" spellcheck="false" autocomplete="off" placeholder="dist" />
                  <span class="help">
                    @if (preset() === 'angular') {
                      Cambia <span class="mono">&lt;proyecto&gt;</span> por el nombre del proyecto en angular.json.
                    } @else {
                      La que tiene el index.html después de compilar.
                    }
                    Relativa a la carpeta del package.json.
                  </span>
                  @if (outDir() && !outDir().includes('<') && !pathOk(outDir())) {<span class="err">Una carpeta relativa al repo, sin "..".</span>}
                </label>
                <label class="field">
                  Carpeta del package.json
                  <input class="mono" [value]="workDir()" (input)="workDir.set($any($event.target).value)" spellcheck="false" autocomplete="off" />
                  <span class="help"><span class="mono">.</span> si está en la raíz del repo.</span>
                  @if (!pathOk(workDir())) {<span class="err">Una carpeta relativa al repo, sin "..".</span>}
                </label>
                @if (build()) {
                  <label class="field">
                    Versión de Node
                    <select [value]="node()" (change)="node.set($any($event.target).value)">
                      @for (v of nodeVersions(); track v) {
                        <option [value]="v" [selected]="node() === v">Node {{ v }}</option>
                      }
                    </select>
                    <span class="help">La que usas para compilar en tu PC.</span>
                  </label>
                }
              </div>
            </div>
          }
        }
      }
      @case (2) {
        <div class="q">
          <h3>Revisa y guarda</h3>
          <dl class="summary">
            @for (e of unit().envs; track e.env) {
              <div><dt>{{ e.env }}</dt><dd>@if (branches()[e.env]) {<span class="mono">{{ branches()[e.env] }}</span>} @else {<span class="muted">sin rama</span>}{{ e.deploy === 'manual' ? ' · manual' : '' }}</dd></div>
            }
            <div><dt>Carpeta del package.json</dt><dd class="mono">{{ workDir() }}</dd></div>
            @if (isApi()) {
              <div><dt>Pruebas</dt><dd class="mono">{{ testCommand() }}</dd></div>
            } @else {
              <div><dt>Compila</dt><dd>{{ build() ? 'en GitHub, con Node ' + node() : 'no: el repo trae la carpeta compilada' }}</dd></div>
              @if (build()) {
                <div><dt>Comando de build</dt><dd class="mono">{{ buildCommand() }}</dd></div>
              }
              <div><dt>Carpeta resultante</dt><dd class="mono">{{ outDir() }}</dd></div>
            }
          </dl>
          @if (changedBranches()) {
            <p class="help">Cambiaste ramas: guardar pide tu código TOTP.</p>
          }
        </div>
      }
    }

    <div class="actions">
      @if (cancellable()) {
        <button type="button" class="ghost" (click)="closed.emit()">Cancelar</button>
      }
      <span class="grow"></span>
      @if (step() > 0) {
        <button type="button" (click)="step.set(step() - 1)">Anterior</button>
      }
      @if (step() < 2) {
        <button type="button" class="primary" [disabled]="!stepOk()" (click)="step.set(step() + 1)">Siguiente</button>
      } @else {
        <button type="button" class="primary" [disabled]="saving() || !stepOk()" (click)="save()">
          @if (saving()) {<span class="spinner"></span>}
          Guardar y armar el archivo
        </button>
      }
    </div>
    <div class="cmdline">{{ command() }}</div>
  `,
  styles: `
    :host { display: grid; }
    .wsteps { list-style: none; margin: 0; padding: 12px 20px 0; display: flex; gap: 6px; flex-wrap: wrap; }
    .wsteps button { display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 13px; font-weight: 600; color: var(--muted); box-shadow: none; }
    .wsteps button:disabled { opacity: 1; cursor: default; }
    .wsteps .n { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: var(--idle-bg); font: 600 11.5px/1 var(--mono); }
    .wsteps li.current button { color: var(--text); }
    .wsteps li.current .n { background: var(--primary); color: #fff; }
    .wsteps li.done .n { background: var(--ok-dot); color: #fff; }
    .q { padding: 14px 20px 4px; display: grid; gap: 10px; }
    h3 { margin: 0; font-size: 15px; }
    .help { margin: 0; }
    .strong { font-weight: 650; }
    .err { font-size: 12.5px; color: var(--bad); font-weight: 500; }
    .envs { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
    .env { display: grid; gap: 6px; align-content: start; }
    .env-name { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 22px; }
    .presets { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
    .preset { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; justify-items: start; justify-content: stretch; align-content: start; text-align: left; white-space: normal; padding: 12px 14px; height: auto; border: 2px solid var(--border); border-radius: 12px; box-shadow: none; }
    .preset.chosen { border-color: var(--primary); background: color-mix(in srgb, var(--primary) 6%, transparent); }
    .preset .muted { font-size: 12.5px; font-weight: 450; }
    .preset .faint { font-size: 12px; overflow-wrap: anywhere; }
    .preset > * { max-width: 100%; }
    .segmented { justify-self: start; }
    .fields { display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); margin-top: 4px; }
    .summary { margin: 0; display: grid; gap: 0; border: 1px solid var(--border); border-radius: var(--radius-sm); }
    .summary > div { display: grid; grid-template-columns: minmax(140px, 220px) minmax(0, 1fr); gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--border); }
    .summary > div:last-child { border-bottom: 0; }
    .summary dt { color: var(--muted); font-size: 13px; }
    .summary dd { margin: 0; overflow-wrap: anywhere; }
    .actions { display: flex; gap: 8px; align-items: center; padding: 14px 20px; flex-wrap: wrap; }
    .grow { flex: 1; }
    .cmdline { white-space: normal; overflow-wrap: anywhere; align-items: flex-start; }
    .fields > label.field { align-content: start; }
    @media (max-width: 720px) {
      .summary > div { grid-template-columns: minmax(0, 1fr); gap: 2px; }
      .segmented { justify-self: stretch; display: grid; grid-template-columns: 1fr 1fr; overflow: visible; }
      .segmented button { white-space: normal; height: auto; min-height: 36px; text-align: center; }
    }
  `,
})
export class WorkflowWizard {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  protected readonly presets = PRESETS;

  readonly app = input.required<string>();
  readonly unit = input.required<CiUnit>();
  readonly cancellable = input(false);
  readonly saved = output<void>();
  readonly closed = output<void>();

  protected readonly step = signal(0);
  protected readonly saving = signal(false);
  protected readonly branches = signal<Record<string, string>>({});
  protected readonly preset = signal<Preset | ''>('');
  protected readonly build = signal(true);
  protected readonly buildCommand = signal('');
  protected readonly outDir = signal('');
  protected readonly workDir = signal('.');
  protected readonly testCommand = signal('');
  protected readonly node = signal('24');

  protected readonly isApi = computed(() => this.unit().type === 'api');
  protected readonly stepNames = computed(() => ['Ramas', this.isApi() ? 'Pruebas' : 'Proyecto', 'Revisar']);
  protected readonly nodeVersions = computed(() => [...new Set([...NODE_VERSIONS, this.unit().node])].sort((a, b) => Number(a) - Number(b)));

  constructor() {
    effect(() => {
      const u = this.unit();
      untracked(() => this.reset(u));
    });
  }

  private reset(u: CiUnit): void {
    this.step.set(0);
    this.branches.set(Object.fromEntries(u.envs.map((e) => [e.env, e.branch ?? ''])));
    // Sin respuestas guardadas no se elige el tipo por la persona: los valores por defecto (www) no son de nadie.
    this.preset.set(u.ci.output !== undefined || u.ci.build !== undefined ? presetOf(u.build.output) : '');
    this.build.set(u.build.build);
    this.buildCommand.set(u.build.build_command);
    this.outDir.set(u.ci.output !== undefined ? u.build.output : '');
    this.workDir.set(u.build.working_directory);
    this.testCommand.set(u.build.test_command);
    this.node.set(u.node);
  }

  protected choose(p: PresetInfo): void {
    this.preset.set(p.id);
    if (p.id === 'other') return;
    this.outDir.set(p.output);
  }

  protected setBranch(env: string, value: string): void {
    this.branches.update((b) => ({ ...b, [env]: value.trim() }));
  }

  protected branchOk(env: string): boolean {
    const b = this.branches()[env] ?? '';
    return b === '' || BRANCH_RE.test(b);
  }

  protected pathOk(v: string): boolean {
    return PATH_RE.test(v);
  }

  protected commandOk(v: string): boolean {
    return COMMAND_RE.test(v);
  }

  protected readonly sameBranch = computed(() => {
    const auto = this.unit().envs.filter((e) => e.deploy === 'auto');
    const seen = new Set<string>();
    for (const e of auto) {
      const b = this.branches()[e.env];
      if (!b) continue;
      if (seen.has(b)) return b;
      seen.add(b);
    }
    return '';
  });

  protected readonly changedBranches = computed(() => {
    const now = this.branches();
    const out: Record<string, string> = {};
    for (const e of this.unit().envs) if ((now[e.env] ?? '') !== (e.branch ?? '')) out[e.env] = now[e.env] ?? '';
    return Object.keys(out).length > 0 ? out : undefined;
  });

  protected readonly stepOk = computed(() => {
    const s = this.step();
    const branchesOk = this.unit().envs.every((e) => this.branchOk(e.env));
    if (s === 0) return branchesOk;
    const projectOk = this.isApi()
      ? this.commandOk(this.testCommand()) && this.pathOk(this.workDir())
      : this.preset() !== '' && this.pathOk(this.outDir()) && !this.outDir().includes('<') && this.pathOk(this.workDir()) && (!this.build() || this.commandOk(this.buildCommand()));
    return s === 1 ? projectOk : branchesOk && projectOk;
  });

  private ciValues(): CiValues {
    return this.isApi()
      ? { working_directory: this.workDir(), test_command: this.testCommand() }
      : { build: this.build(), ...(this.build() ? { build_command: this.buildCommand() } : {}), output: this.outDir(), working_directory: this.workDir() };
  }

  /** El mismo cambio por comando, en el servidor. */
  protected readonly command = computed(() => {
    const u = this.unit();
    const parts = ['sudo hangar ci config', u.ref];
    for (const [env, b] of Object.entries(this.changedBranches() ?? {})) parts.push(`--branch ${arg(`${env}=${b}`)}`);
    if (this.isApi()) {
      parts.push(`--working-directory ${arg(this.workDir())}`, `--test-command ${arg(this.testCommand())}`);
    } else {
      parts.push(`--build ${this.build()}`);
      if (this.build()) parts.push(`--build-command ${arg(this.buildCommand())}`);
      parts.push(`--output ${arg(this.outDir() || '<carpeta>')}`, `--working-directory ${arg(this.workDir())}`);
      if (this.build() && this.node() !== u.node) parts.push(`--node ${this.node()}`);
    }
    return parts.join(' ');
  });

  async save(): Promise<void> {
    const u = this.unit();
    const body = {
      ...(u.component ? { component: u.component } : {}),
      ci: this.ciValues(),
      ...(this.changedBranches() ? { branches: this.changedBranches() } : {}),
      ...(!this.isApi() && this.build() && this.node() !== u.node ? { node: this.node() } : {}),
    };
    this.saving.set(true);
    try {
      const r = await this.api.send('PUT', `/api/apps/${encodeURIComponent(this.app())}/ci`, body, 'Cambiar la rama de un entorno necesita tu código TOTP.');
      if (r === undefined) return;
      this.toasts.show('ok', 'Workflow armado', `Respuestas guardadas en el registro de ${this.app()}. Copia el archivo de abajo.`);
      this.saved.emit();
    } catch (e) {
      this.toasts.show('bad', 'No se pudo guardar', errorText(e));
    } finally {
      this.saving.set(false);
    }
  }
}
