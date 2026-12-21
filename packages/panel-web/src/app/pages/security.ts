import { Component, computed, inject, signal, type OnInit } from '@angular/core';
import { Api, errorText, Session } from '../api';
import type { SecurityMeasure, SecurityStatus } from '../types';
import { copyText } from '../ui/clipboard';
import { Dialogs } from '../ui/dialogs';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';

const GROUPS: { id: SecurityMeasure['group']; title: string; hint: string }[] = [
  { id: 'ssh', title: 'SSH', hint: 'Cómo se entra a la terminal del servidor' },
  { id: 'network', title: 'Red', hint: 'Qué puede llegar desde internet' },
  { id: 'system', title: 'Sistema', hint: 'Parches de seguridad de Ubuntu' },
];

/**
 * Seguridad del servidor (D-112, D-113): cada medida con lo que hace, por qué se recomienda, lo que
 * conviene saber, el comando que la cambia y un interruptor (admin, con TOTP). hangar no activa
 * ninguna sola: las inactivas se recomiendan. Antes de cambiar se muestra lo que va a pasar; si algo
 * puede dejar a alguien fuera, se escribe el nombre del servidor.
 */
@Component({
  selector: 'hangar-security',
  imports: [Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Seguridad</h1>
        <div class="sub">hangar no activa ninguna medida si no se lo pides. Actívalas una por una cuando estés listo, aquí o con el comando de cada una.</div>
      </div>
      <button (click)="load()" [disabled]="loading()">
        @if (loading()) {<span class="spinner"></span>} @else {<hangar-icon name="refresh" [size]="15" />}
        Revisar de nuevo
      </button>
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
      @if (status(); as s) {
        <section class="card summary">
          <div class="count">
            <strong>{{ activeCount() }} de {{ s.measures.length }}</strong>
            <span class="muted">medidas activas</span>
          </div>
          @if (pendingCount() > 0) {
            <span class="rec-count"><hangar-icon name="shield" [size]="15" />Se recomienda activar {{ pendingCount() === 1 ? 'la que falta' : 'las ' + pendingCount() + ' que faltan' }}</span>
          }
          <div class="bar" role="img" [attr.aria-label]="activeCount() + ' de ' + s.measures.length + ' activas'">
            @for (m of s.measures; track m.id) {
              <span [class.on]="m.active" [title]="m.title + (m.active ? ': activa' : ': inactiva')"></span>
            }
          </div>
          @if (!canEdit) {
            <span class="muted ro">Solo un admin puede cambiarlas.</span>
          }
        </section>

        @if (!s.admin_has_keys) {
          <section class="notice keys">
            <hangar-icon name="key" [size]="17" />
            <div class="k-body">
              <strong>{{ s.admin }} no tiene llave SSH, así que "Entrar por SSH solo con llave" no se puede activar todavía.</strong>
              <span>Sin llave, apagar la contraseña te dejaría fuera. Agrégala así y vuelve a esta página:</span>
              <button class="ghost sm how" (click)="showHow.set(!showHow())" [attr.aria-expanded]="showHow()">
                <hangar-icon name="chevron" [size]="12" [class.open]="showHow()" />{{ showHow() ? 'Ocultar los pasos' : 'Ver cómo agregar tu llave' }}
              </button>
              @if (showHow()) {
                <ol class="steps">
                  @for (st of keySteps(); track $index) {
                    <li>
                      <span>{{ st.text }}</span>
                      @if (st.cmd) {
                        <span class="cmdline">
                          <code>{{ st.cmd }}</code>
                          <button class="ghost sm" (click)="copy('step' + $index, st.cmd)" [attr.aria-label]="'Copiar: ' + st.cmd">
                            <hangar-icon [name]="copied() === 'step' + $index ? 'check' : 'copy'" [size]="14" />
                          </button>
                        </span>
                      }
                    </li>
                  }
                </ol>
              }
            </div>
          </section>
        }

        @for (g of groups; track g.id) {
          <section class="card">
            <div class="card-head">
              <h2>{{ g.title }}</h2>
              <span class="hint">{{ g.hint }}</span>
            </div>
            <ul class="measures">
              @for (m of byGroup()[g.id]; track m.id) {
                <li class="m" [class.busy]="busy() === m.id">
                  <div class="m-main">
                    <div class="m-head">
                      <h3>{{ m.title }}</h3>
                      <span class="pill" [class.ok]="m.active" [class.plain]="!m.active">{{ m.active ? 'Activa' : 'Inactiva' }}</span>
                      @if (m.recommended) {
                        <span class="tag rec">Recomendada</span>
                      } @else if (m.setting !== 'default') {
                        <span class="tag set">{{ m.setting === 'on' ? 'Activada por ti' : 'Apagada por ti' }}</span>
                      }
                    </div>
                    <p class="what">{{ m.what }}</p>
                    <p class="why"><span class="lbl">Por qué</span>{{ m.why }}</p>
                    <p class="caution"><span class="lbl">Ten en cuenta</span>{{ m.caution }}</p>
                    @if (m.note) {
                      <p class="note"><hangar-icon name="alert" [size]="14" /><span>{{ m.note }}</span></p>
                    }
                    <div class="cmd">
                      <span class="lbl">{{ m.active ? 'Apagar' : 'Activar' }} por comando</span>
                      <span class="cmdline">
                        <code>{{ m.command }}</code>
                        <button class="ghost sm" (click)="copy(m.id, m.command)" [attr.aria-label]="'Copiar: ' + m.command">
                          <hangar-icon [name]="copied() === m.id ? 'check' : 'copy'" [size]="14" />
                        </button>
                      </span>
                    </div>
                  </div>
                  <div class="m-ctl">
                    <button
                      class="switch"
                      role="switch"
                      [attr.aria-checked]="m.active"
                      [attr.aria-label]="m.title"
                      [disabled]="!canEdit || !!busy()"
                      [title]="canEdit ? (m.active ? 'Apagar' : 'Activar') : 'Solo un admin puede cambiarla'"
                      (click)="change(m, m.active ? 'off' : 'on')"
                    >
                      <span class="knob">
                        @if (busy() === m.id) {
                          <span class="spinner"></span>
                        }
                      </span>
                    </button>
                    <span class="sw-label">{{ m.active ? 'Activa' : 'Apagada' }}</span>
                  </div>
                </li>
              }
            </ul>
          </section>
        }
        <p class="foot muted">
          Todo esto también se hace por comando: <span class="mono">sudo hangar security</span> las muestra, <span class="mono">sudo hangar security set &lt;medida&gt; on | off</span> las cambia y con <span class="mono">--check</span> ves lo que haría sin cambiar nada.
        </p>
      } @else if (!error()) {
        <div class="skeleton" style="height: 120px"></div>
        <div class="skeleton" style="height: 320px"></div>
      }
    </div>
  `,
  styles: `
    .page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; max-width: 1040px; }
    .summary { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; padding: 14px 18px; }
    .count { display: grid; gap: 1px; min-width: 128px; }
    .count strong { font-size: 18px; font-weight: 650; font-variant-numeric: tabular-nums; }
    .bar { display: flex; gap: 4px; flex: 1; min-width: 160px; max-width: 360px; }
    .bar span { flex: 1; height: 8px; border-radius: 2px; background: var(--idle-bg); border: 1px solid var(--border-strong); }
    .bar span.on { background: var(--ok-dot); border-color: var(--ok-dot); }
    .ro { margin-left: auto; font-size: 13px; }

    .keys { align-items: flex-start; }
    .keys > hangar-icon { color: var(--warn); margin-top: 2px; flex: none; }
    .k-body { display: grid; gap: 6px; min-width: 0; }
    .k-body > span { color: var(--text-2); }
    .how { justify-self: start; margin-left: -10px; color: var(--accent-ink); }
    .how hangar-icon { transition: transform 0.15s ease; }
    .how hangar-icon.open { transform: rotate(90deg); }
    .steps { margin: 2px 0 0; padding-left: 20px; display: grid; gap: 10px; }
    .steps li { display: grid; gap: 4px; color: var(--text-2); }
    .cmdline { display: flex; align-items: center; gap: 4px; min-width: 0; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 2px 2px 2px 10px; }
    .cmdline code { flex: 1; min-width: 0; font: 12.5px/1.5 var(--mono); color: var(--text); white-space: normal; overflow-wrap: anywhere; }
    .cmdline button { flex: none; }

    .measures { list-style: none; margin: 0; padding: 0; }
    .m { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 20px; padding: 16px 18px; }
    .m + .m { border-top: 1px solid var(--border); }
    .m-main { display: grid; gap: 6px; min-width: 0; }
    .m-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .m-head h3 { font-size: 15px; font-weight: 620; margin: 0; }
    .tag.set { font-family: var(--sans); color: var(--text-2); }
    .tag.rec { font-family: var(--sans); color: var(--accent-ink); border-color: color-mix(in srgb, var(--primary) 45%, var(--border-strong)); }
    .rec-count { display: inline-flex; align-items: center; gap: 6px; color: var(--accent-ink); font-size: 13.5px; font-weight: 560; }
    .cmd { display: grid; gap: 4px; margin-top: 4px; max-width: 72ch; }
    .cmd .lbl { font-size: 12.5px; }
    .m p { margin: 0; max-width: 72ch; line-height: 1.5; }
    .what { color: var(--text); }
    .why, .caution { color: var(--text-2); font-size: 13.5px; }
    .lbl { font-weight: 620; color: var(--muted); margin-right: 6px; }
    .lbl::after { content: ':'; }
    .note { display: flex; gap: 8px; align-items: flex-start; font-size: 13.5px; color: var(--text); background: var(--warn-bg); border: 1px solid color-mix(in srgb, var(--warn-dot) 40%, transparent); border-radius: var(--radius-sm); padding: 7px 10px; margin-top: 4px !important; }
    .note hangar-icon { color: var(--warn); flex: none; margin-top: 2px; }

    .m-ctl { display: grid; justify-items: end; align-content: start; gap: 6px; min-width: 120px; }
    .switch { position: relative; flex: none; width: 46px; height: 26px; min-height: 26px; min-width: 46px; padding: 0; border-radius: 13px; border: 1px solid var(--border-strong); background: var(--idle-bg); }
    .switch .knob { position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; border-radius: 50%; background: var(--text-2); display: grid; place-items: center; transition: transform 0.16s var(--ease), background 0.16s; }
    .switch[aria-checked='true'] { background: var(--ok-dot); border-color: var(--ok-dot); }
    .switch[aria-checked='true'] .knob { transform: translateX(20px); background: #fff; }
    .switch:disabled { opacity: 0.6; cursor: default; }
    .switch .spinner { width: 12px; height: 12px; }
    .sw-label { font-size: 12.5px; color: var(--muted); }
    .m.busy { background: var(--surface-2); }
    .foot { font-size: 13px; margin: 0; }
    @media (prefers-reduced-motion: reduce) {
      .switch .knob, .how hangar-icon { transition: none; }
    }
    @media (max-width: 720px) {
      .topbar { flex-wrap: wrap; }
      .m { grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 14px; }
      .switch { width: 52px; min-width: 52px; height: 30px; min-height: 30px; border-radius: 15px; }
      .switch .knob { width: 24px; height: 24px; }
      .switch[aria-checked='true'] .knob { transform: translateX(22px); }
      .m-ctl { grid-auto-flow: column; justify-content: start; justify-items: start; align-items: center; min-width: 0; }
      .bar { max-width: none; }
      .ro { margin-left: 0; width: 100%; }
    }
  `,
})
export class SecurityPage implements OnInit {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  protected readonly canEdit = inject(Session).can('admin');
  protected readonly groups = GROUPS;

  protected readonly status = signal<SecurityStatus | null>(null);
  protected readonly error = signal('');
  protected readonly loading = signal(false);
  protected readonly busy = signal('');
  protected readonly showHow = signal(false);
  protected readonly copied = signal('');
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly activeCount = computed(() => this.status()?.measures.filter((m) => m.active).length ?? 0);
  protected readonly pendingCount = computed(() => this.status()?.measures.filter((m) => m.recommended).length ?? 0);
  protected readonly byGroup = computed(() => {
    const out: Record<string, SecurityMeasure[]> = { ssh: [], network: [], system: [] };
    for (const m of this.status()?.measures ?? []) out[m.group]!.push(m);
    return out;
  });
  protected readonly keySteps = computed(() => {
    const admin = this.status()?.admin ?? 'ubuntu';
    const home = admin === 'root' ? '/root' : `/home/${admin}`;
    return [
      { text: 'En tu PC, abre PowerShell (o la terminal en Mac y Linux) y crea tu llave. Presiona Enter en todas las preguntas:', cmd: 'ssh-keygen -t ed25519' },
      { text: `Cópiala al servidor. Te pide la contraseña de ${admin} una última vez (cambia IP-DEL-SERVIDOR por la IP):`, cmd: `type $env:USERPROFILE\\.ssh\\id_ed25519.pub | ssh ${admin}@IP-DEL-SERVIDOR "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"` },
      { text: 'En Mac o Linux, el paso anterior es más corto:', cmd: `ssh-copy-id ${admin}@IP-DEL-SERVIDOR` },
      { text: `Prueba en otra ventana que entras sin contraseña. La llave queda en ${home}/.ssh/authorized_keys.`, cmd: `ssh ${admin}@IP-DEL-SERVIDOR` },
      { text: 'Vuelve aquí, pulsa "Revisar de nuevo" y activa lo que quieras.' },
    ];
  });

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.status.set(await this.api.security());
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  async change(m: SecurityMeasure, value: 'on' | 'off'): Promise<void> {
    if (!this.canEdit || this.busy()) return;
    const verb = value === 'on' ? 'Activar' : 'Apagar';
    this.busy.set(m.id);
    try {
      const c = await this.api.securityCheck(m.id, value);
      if (c.blocked) {
        this.toasts.show('bad', `No se puede ${verb.toLowerCase()}`, c.blocked);
        return;
      }
      const ok = await this.dialogs.confirm({
        title: `${verb}: ${m.title}`,
        body: c.warnings.length > 0 ? 'Esto es lo que va a pasar. Lee los avisos antes de seguir.' : 'Esto es lo que va a pasar:',
        points: [...c.actions.map((text) => ({ text })), ...c.warnings.map((text) => ({ text, warn: true }))],
        detail: `sudo hangar security set ${m.id} ${value}`,
        confirmText: verb,
        danger: c.warnings.length > 0,
        ...(c.confirm ? { typeToConfirm: c.confirm } : {}),
        icon: 'shield',
      });
      if (!ok) return;
      const r = await this.api.act(`/api/security/${encodeURIComponent(m.id)}`, { value, ...(c.confirm ? { confirm: c.confirm } : {}) }, 'Cambiar la seguridad del servidor necesita tu código TOTP.');
      if (r === undefined) return;
      this.toasts.show('ok', `${m.title}: ${c.active_after ? 'activa' : 'apagada'}`);
      await this.load();
    } catch (e) {
      this.toasts.show('bad', `No se pudo ${verb.toLowerCase()}`, errorText(e));
    } finally {
      this.busy.set('');
    }
  }

  async copy(id: string, text: string): Promise<void> {
    if (await copyText(text)) {
      this.copied.set(id);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.copied.set(''), 1800);
    } else {
      this.toasts.show('bad', 'No se pudo copiar', 'Selecciona el texto y cópialo a mano.');
    }
  }
}
