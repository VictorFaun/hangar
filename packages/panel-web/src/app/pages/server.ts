import { Component, inject, signal, type OnDestroy, type OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorText } from '../api';
import { ago, when } from '../format';
import type { ServerSecret, SystemInfo, UpdateCheck } from '../types';
import { Dialogs } from '../ui/dialogs';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';

/** Cuánto se espera a que termine una actualización antes de dar aviso (install.sh puede tardar). */
const UPDATE_TIMEOUT_MS = 20 * 60_000;
const POLL_MS = 4_000;

interface Running {
  to: string;
  since: number;
  /** El panel dejó de responder (se está reiniciando): se muestra como paso normal. */
  restarting: boolean;
}

/** Servidor (solo admin): versión de hangar con su actualización (D-109) y secretos del servidor (D-108). */
@Component({
  selector: 'hangar-server',
  imports: [Icon, RouterLink],
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Servidor</h1>
        <div class="sub">Versión de hangar y secretos del servidor. Solo lo ven los administradores.</div>
      </div>
    </header>
    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      <section class="card">
        <div class="card-head">
          <div>
            <h2>Versión de hangar</h2>
            <span class="hint">Actualizar hangar no reinicia ni redespliega tus apps</span>
          </div>
          @if (sys(); as s) {
            <span class="mono version">{{ s.versions.hangar }}</span>
          }
        </div>
        <div class="pad">
          @if (running(); as r) {
            <div class="progress" role="status" aria-live="polite">
              <span class="spinner"></span>
              <div>
                <strong>Actualizando a {{ r.to }}…</strong>
                <p>
                  @if (r.restarting) {
                    El panel se está reiniciando con la versión nueva. Esta página vuelve sola.
                  } @else {
                    hangar instala la versión nueva junto a la actual y cambia cuando todo está listo. Al terminar reinicia el panel; esta página se actualiza sola.
                  }
                </p>
              </div>
            </div>
          } @else if (sys(); as s) {
            @if (s.update; as u) {
              <div class="update-box" [class.blocked]="!!u.blocked">
                <hangar-icon [name]="u.blocked ? 'alert' : 'rocket'" [size]="18" />
                <div class="n-text">
                  <strong>Hay una versión nueva: {{ u.latest }}</strong>
                  <span>
                    @if (u.blocked) {
                      {{ u.blocked }}.
                    } @else {
                      Revisa los cambios antes de actualizar.
                    }
                    <span class="faint" [title]="when(u.checked_at)">Consultada {{ ago(u.checked_at) }}.</span>
                  </span>
                </div>
                @if (!u.blocked) {
                  <div class="n-act">
                    @if (!check()) {
                      <button (click)="loadCheck(u.latest)" [disabled]="checking()">
                        @if (checking()) {<span class="spinner"></span>}
                        Ver cambios
                      </button>
                    }
                    <button class="primary" (click)="update(u.latest)" [disabled]="busy()"><hangar-icon name="rocket" [size]="15" />Actualizar a {{ u.latest }}</button>
                  </div>
                }
              </div>
              @if (check(); as c) {
                <div class="changes">
                  <h3>Cambios de {{ c.from }} a {{ c.to }}</h3>
                  <pre class="changelog">{{ c.check.changelog || 'La versión no trae notas de cambios.' }}</pre>
                  <ul class="facts">
                    <li>
                      @if (c.check.migrations.length) {
                        Migra la configuración: {{ migrationsText(c) }}. Antes guarda una copia de /etc/hangar.
                      } @else {
                        No cambia el formato de la configuración.
                      }
                    </li>
                    <li>
                      @if (c.check.vhosts.length) {
                        Regenera {{ c.check.vhosts.length }} {{ c.check.vhosts.length === 1 ? 'sitio' : 'sitios' }} de Nginx (se prueban con nginx -t antes de recargar).
                      } @else {
                        No cambia los sitios de Nginx.
                      }
                    </li>
                  </ul>
                </div>
              }
            } @else {
              @if (s.update_check?.error; as e) {
                <div class="error-box">No se pudo buscar versiones nuevas ({{ ago(s.update_check?.error_at) }}): {{ e }}</div>
              } @else if (s.update_check?.checked_at; as at) {
                <p class="ok-line"><span class="pill ok" aria-hidden="true"></span><span>hangar está al día. <span class="faint" [title]="when(at)">Última búsqueda: {{ ago(at) }}.</span></span></p>
              } @else {
                <p class="ok-line muted">Todavía no se han buscado versiones nuevas.</p>
              }
            }
            <div class="search">
              <button class="sm" (click)="search()" [disabled]="searching()">
                @if (searching()) {<span class="spinner"></span>} @else {<hangar-icon name="search" [size]="14" />}
                Buscar ahora
              </button>
              <span class="faint">hangar también busca solo, una vez al día.</span>
            </div>
            @if (lastFailure(); as f) {
              <div class="error-box">La última actualización falló ({{ ago(f.ts) }}): {{ f.error }}. hangar volvió solo a la versión anterior.</div>
            }
          } @else {
            <div class="skeleton" style="height: 54px"></div>
          }
        </div>
      </section>

      @if (sys()?.workflows_outdated?.length) {
        <section class="card">
          <div class="card-head">
            <div>
              <h2>Workflows antiguos</h2>
              <span class="hint">Siguen desplegando, pero conviene cambiarlos por el archivo nuevo</span>
            </div>
          </div>
          <div class="pad">
            <p class="lead">Abre la conexión de cada app y reemplaza el archivo del workflow en su repo por el que muestra (paso 4). Las llaves y los secrets no cambian.</p>
            <ul class="cmds">
              @for (a of sys()!.workflows_outdated!; track a) {
                <li><a [routerLink]="['/apps', a, 'conectar']">{{ a }}</a> <span class="faint mono">· sudo hangar ci setup {{ a }}</span></li>
              }
            </ul>
          </div>
        </section>
      }

      <section class="card">
        <div class="card-head">
          <div>
            <h2>Secretos del servidor</h2>
            <span class="hint">Se guardan en /etc/hangar/secrets (600). Nunca se muestran: solo se reemplazan</span>
          </div>
        </div>
        @if (editing(); as name) {
          <form class="editor" (submit)="$event.preventDefault(); save()">
            <label class="field grow">
              Valor nuevo de <span class="mono">{{ name }}</span>
              <div class="secret">
                <input name="value" [value]="value()" (input)="value.set($any($event.target).value)" [type]="show() ? 'text' : 'password'" autocomplete="new-password" spellcheck="false" placeholder="se guarda sin mostrarse" />
                <button type="button" class="ghost sm" (click)="show.set(!show())" [attr.aria-label]="show() ? 'Ocultar' : 'Mostrar'"><hangar-icon name="eye" [size]="15" /></button>
              </div>
            </label>
            <div class="ed-actions">
              <button type="button" class="ghost" (click)="cancel()">Cancelar</button>
              <button type="submit" class="primary" [disabled]="busy() || !value().trim()">
                @if (busy()) {<span class="spinner"></span>}
                Guardar
              </button>
            </div>
            <p class="help">Pide tu código TOTP. Queda en la auditoría, sin el valor.</p>
          </form>
        }
        @if (secrets(); as list) {
          <table class="grid">
            <thead><tr><th>Secreto</th><th>Para qué</th><th>Estado</th><th class="r"></th></tr></thead>
            <tbody>
              @for (s of list; track s.name) {
                <tr>
                  <td class="mono strong nowrap">{{ s.name }}</td>
                  <td class="muted">{{ s.note }}</td>
                  <td class="nowrap">
                    @if (s.set) {
                      <span class="pill ok">cargado</span>
                    } @else {
                      <span class="pill">sin cargar</span>
                    }
                  </td>
                  <td class="r nowrap">
                    <button class="sm" (click)="startEdit(s.name)" [disabled]="!!editing()"><hangar-icon name="key" [size]="14" />{{ s.set ? 'Reemplazar' : 'Cargar' }}</button>
                    @if (s.set) {
                      <button class="sm danger-ghost" (click)="remove(s)" [disabled]="busy()" [attr.aria-label]="'Borrar ' + s.name"><hangar-icon name="trash" [size]="14" /></button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        } @else {
          <div class="pad"><div class="skeleton" style="height: 120px"></div></div>
        }
      </section>
      <p class="hint foot"><span class="mono">github.token</span> solo hace falta si el repo de hangar es privado: un token de solo lectura (Contents: read) de ese repo.</p>
    </div>
  `,
  styles: `
    .pad { padding: 16px 20px; display: grid; gap: 12px; }
    .card + .card { margin-top: 16px; }
    .card-head h2 { margin-bottom: 2px; }
    .version { font-size: 15px; font-weight: 650; padding: 4px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-2); }
    .update-box { display: flex; align-items: center; gap: 14px; padding: 12px 14px; border-radius: var(--radius-sm); border: 1px solid var(--accent); background: var(--primary-soft); }
    .update-box > hangar-icon { color: var(--accent); flex: none; }
    .update-box.blocked { border-color: var(--border); background: var(--surface-2); }
    .update-box.blocked > hangar-icon { color: var(--warn, var(--muted)); }
    .n-text { display: grid; gap: 2px; flex: 1; min-width: 0; }
    .n-act { display: flex; gap: 8px; flex-wrap: wrap; }
    .changes h3 { font-size: 13px; margin: 0 0 8px; }
    .changelog { margin: 0; max-height: 320px; overflow: auto; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-2); font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; }
    .facts { margin: 10px 0 0; padding-left: 18px; color: var(--text-2); font-size: 13px; display: grid; gap: 4px; }
    .ok-line { display: flex; align-items: center; gap: 10px; margin: 0; }
    .search { display: flex; align-items: center; gap: 12px; font-size: 13px; }
    .progress { display: flex; gap: 14px; align-items: flex-start; }
    .progress .spinner { margin-top: 3px; }
    .progress p { margin: 4px 0 0; color: var(--text-2); }
    .lead { margin: 0; color: var(--text-2); }
    .cmds { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
    .strong { font-weight: 650; }
    .editor { display: grid; grid-template-columns: 1fr auto; gap: 14px; align-items: end; padding: 16px 20px; background: var(--surface-2); border-bottom: 1px solid var(--border); }
    .editor .help { grid-column: 1 / -1; margin: 0; }
    .secret { display: flex; align-items: center; gap: 4px; }
    .secret input { flex: 1; }
    .ed-actions { display: flex; gap: 8px; }
    td .sm + .sm { margin-left: 6px; }
    .foot { font-size: 12.5px; color: var(--muted); margin: 10px 2px 0; }
    @media (max-width: 720px) {
      .update-box { flex-wrap: wrap; }
      .n-act { width: 100%; }
      .editor { grid-template-columns: 1fr; }
      .grid th:nth-child(2), .grid td:nth-child(2) { display: none; }
    }
  `,
})
export class ServerPage implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  protected readonly ago = ago;
  protected readonly when = when;

  protected readonly sys = signal<SystemInfo | null>(null);
  protected readonly secrets = signal<ServerSecret[] | null>(null);
  protected readonly error = signal('');
  protected readonly check = signal<UpdateCheck | null>(null);
  protected readonly checking = signal(false);
  protected readonly searching = signal(false);
  protected readonly running = signal<Running | null>(null);
  protected readonly lastFailure = signal<{ ts: string; error: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly editing = signal<string | null>(null);
  protected readonly value = signal('');
  protected readonly show = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  ngOnInit(): void {
    void this.load();
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }

  private async load(): Promise<void> {
    try {
      const [sys, secrets, audit, starts] = await Promise.all([
        this.api.system(),
        this.api.secrets(),
        this.api.audit({ command: 'self-update', limit: 1 }),
        this.api.audit({ command: 'self-update start', limit: 1 }),
      ]);
      this.sys.set(sys);
      this.secrets.set(secrets);
      const last = audit[0];
      this.lastFailure.set(last && last.result !== 'ok' ? { ts: last.ts, error: last.error ?? 'error desconocido' } : null);
      this.error.set('');
      // Una actualización lanzada (quizá desde otra pestaña) que todavía no termina: se sigue.
      const start = starts[0];
      const to = typeof start?.args['to'] === 'string' ? start.args['to'] : '';
      const since = start ? Date.parse(start.ts) : 0;
      const finished = last && Date.parse(last.ts) >= since;
      if (!this.running() && start?.result === 'ok' && to && to !== sys.versions.hangar && !finished && Date.now() - since < UPDATE_TIMEOUT_MS) {
        this.running.set({ to, since, restarting: false });
        this.poll();
      }
    } catch (e) {
      this.error.set(errorText(e));
    }
  }

  protected migrationsText(c: UpdateCheck): string {
    return c.check.migrations.map((m) => `${m.file} (${m.applied.join(', ')})`).join('; ');
  }

  /** Consulta GitHub en el momento (D-125). */
  async search(): Promise<void> {
    this.searching.set(true);
    try {
      const r = await this.api.act<{ latest?: string; update_available: boolean; error?: string; source?: string }>('/api/update/search');
      this.check.set(null);
      this.sys.set(await this.api.system());
      document.dispatchEvent(new Event('hangar-system'));
      if (r?.error) this.toasts.show('bad', 'No se pudo buscar', r.error);
      else if (r?.update_available) this.toasts.show('ok', `Hay una versión nueva: ${r.latest}`, '');
      else if (r && !r.source) this.toasts.show('info', 'Sin origen de actualizaciones', 'server.yml no tiene updates.source.');
      else this.toasts.show('ok', 'hangar está al día', '');
    } catch (e) {
      this.toasts.show('bad', 'No se pudo buscar', errorText(e));
    } finally {
      this.searching.set(false);
    }
  }

  async loadCheck(version: string): Promise<void> {
    this.checking.set(true);
    try {
      this.check.set(await this.api.updateCheck(version));
    } catch (e) {
      this.toasts.show('bad', 'No se pudieron revisar los cambios', errorText(e));
    } finally {
      this.checking.set(false);
    }
  }

  async update(version: string): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `Actualizar hangar a ${version}`,
      body: 'hangar instala la versión nueva junto a la actual, revisa que todo funcione y cambia. Si algo falla, vuelve solo a la anterior. Las apps no se reinician; el panel sí, al terminar.',
      detail: `hangar self-update ${version}`,
      confirmText: 'Actualizar',
      typeToConfirm: version,
      icon: 'rocket',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      const r = await this.api.act('/api/update', { version, confirm: version }, `Actualizar hangar a ${version} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.lastFailure.set(null);
      this.running.set({ to: version, since: Date.now(), restarting: false });
      this.poll();
    } catch (e) {
      this.toasts.show('bad', 'No se pudo iniciar la actualización', errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** Pregunta cada pocos segundos hasta ver la versión nueva o un error en la auditoría. */
  private poll(): void {
    this.timer = setTimeout(async () => {
      const r = this.running();
      if (!r) return;
      try {
        const [sys, audit] = await Promise.all([this.api.system(), this.api.audit({ command: 'self-update', limit: 1 })]);
        this.running.set({ ...r, restarting: false });
        if (sys.versions.hangar === r.to) {
          this.running.set(null);
          this.check.set(null);
          this.toasts.show('ok', `hangar ${r.to} activo`, 'Las apps siguieron funcionando sin reiniciarse.');
          document.dispatchEvent(new Event('hangar-system'));
          await this.load();
          return;
        }
        const last = audit[0];
        if (last && last.result !== 'ok' && Date.parse(last.ts) >= r.since - 60_000) {
          this.running.set(null);
          await this.load();
          return;
        }
      } catch {
        // El panel se reinicia al terminar: unos segundos sin respuesta son normales.
        this.running.set({ ...r, restarting: true });
      }
      if (Date.now() - r.since > UPDATE_TIMEOUT_MS) {
        this.running.set(null);
        this.error.set('La actualización está tardando más de lo normal. Revisa en el servidor: sudo hangar version y sudo journalctl -u "hangar-self-update-*".');
        return;
      }
      this.poll();
    }, POLL_MS);
  }

  startEdit(name: string): void {
    this.value.set('');
    this.show.set(false);
    this.editing.set(name);
  }

  cancel(): void {
    this.editing.set(null);
    this.value.set('');
  }

  async save(): Promise<void> {
    const name = this.editing();
    if (!name || !this.value().trim()) return;
    this.busy.set(true);
    try {
      const r = await this.api.send('PUT', `/api/secrets/${encodeURIComponent(name)}`, { value: this.value() }, `Guardar ${name} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.toasts.show('ok', `${name} guardado`, name === 'github.token' ? 'hangar vuelve a buscar versiones nuevas en la próxima revisión.' : 'Las alertas lo usan desde ya.');
      this.cancel();
      this.secrets.set(await this.api.secrets());
    } catch (e) {
      this.toasts.show('bad', 'No se pudo guardar', errorText(e));
    } finally {
      this.busy.set(false);
      this.value.set('');
    }
  }

  async remove(s: ServerSecret): Promise<void> {
    const ok = await this.dialogs.confirm({ title: `Borrar ${s.name}`, body: `Se borra de /etc/hangar/secrets. ${s.note}: deja de funcionar hasta que lo cargues de nuevo.`, detail: `hangar secret unset ${s.name}`, confirmText: 'Borrar', danger: true, icon: 'trash' });
    if (!ok) return;
    this.busy.set(true);
    try {
      const r = await this.api.send('DELETE', `/api/secrets/${encodeURIComponent(s.name)}`, {}, `Borrar ${s.name} necesita tu código TOTP.`);
      if (r === undefined) return;
      this.toasts.show('ok', `${s.name} borrado`, '');
      this.secrets.set(await this.api.secrets());
    } catch (e) {
      this.toasts.show('bad', 'No se pudo borrar', errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
