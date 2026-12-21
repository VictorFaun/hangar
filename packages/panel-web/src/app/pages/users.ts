import { Component, computed, inject, signal, type OnInit } from '@angular/core';
import { Api, errorText } from '../api';
import { ago, when } from '../format';
import type { NewTotp, PanelUserRow, Role } from '../types';
import { copyText } from '../ui/clipboard';
import { Dialogs } from '../ui/dialogs';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';

const ROLES: { id: Role; title: string; what: string }[] = [
  { id: 'lector', title: 'Lector', what: 'Ve todo: apps, logs, backups, estado y auditoría. No cambia nada.' },
  { id: 'operador', title: 'Operador', what: 'Además reinicia, pausa, vuelve a una release, promueve y migra.' },
  { id: 'admin', title: 'Admin', what: 'Todo: crea y edita apps, variables, backups, seguridad, actualizaciones y usuarios.' },
];
const ROLE_TITLE: Record<Role, string> = { lector: 'Lector', operador: 'Operador', admin: 'Admin' };
const USER = /^[a-z][a-z0-9._-]{1,31}$/;
const MIN_PASSWORD = 12;

/** Contraseña aleatoria de 20 caracteres, sin los que se confunden (0/O, 1/l/I). */
function generatePassword(): string {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const out: string[] = [];
  const buf = new Uint32Array(1);
  while (out.length < 20) {
    crypto.getRandomValues(buf);
    const v = buf[0]!;
    if (v < Math.floor(2 ** 32 / chars.length) * chars.length) out.push(chars[v % chars.length]!);
  }
  return out.join('');
}

type Editing = { kind: 'new' } | { kind: 'password'; user: string };

/**
 * Usuarios del panel (D-114): la lista con rol, 2FA y último acceso, y para el admin agregar,
 * cambiar el rol, dar una contraseña o un 2FA nuevos y quitar. Cada cambio pide el código TOTP.
 * El QR del 2FA de un usuario nuevo se muestra una sola vez.
 */
@Component({
  selector: 'hangar-users',
  imports: [Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Usuarios</h1>
        <div class="sub">Quién entra al panel y qué puede hacer. Todos entran con contraseña y código 2FA.</div>
      </div>
      <button class="primary" (click)="startNew()" [disabled]="editing()?.kind === 'new' || !!created()"><hangar-icon name="plus" [size]="15" />Agregar usuario</button>
    </header>

    <div class="page">
      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }

      @if (created(); as c) {
        <section class="card created" aria-live="polite">
          <div class="c-qr"><img [src]="c.totp.qr" width="200" height="200" [alt]="'Código QR del 2FA de ' + c.totp.username" /></div>
          <div class="c-body">
            <h2>{{ c.title }}</h2>
            <p>Escanea el código con la app de autenticación de <strong>{{ c.totp.username }}</strong> (Google Authenticator, Authy o similar). <strong>Se muestra una sola vez</strong>: cuando cierres este cuadro no se puede volver a ver.</p>
            <p class="muted">Si no puede escanearlo, que ingrese a mano esta clave en su app:</p>
            <span class="valbox">
              <code>{{ grouped(c.totp.secret) }}</code>
              <button class="ghost sm" (click)="copy('secret', c.totp.secret)" aria-label="Copiar la clave"><hangar-icon [name]="copied() === 'secret' ? 'check' : 'copy'" [size]="14" /></button>
            </span>
            @if (c.password) {
              <p class="muted">Contraseña generada:</p>
              <span class="valbox">
                <code>{{ c.password }}</code>
                <button class="ghost sm" (click)="copy('pass', c.password)" aria-label="Copiar la contraseña"><hangar-icon [name]="copied() === 'pass' ? 'check' : 'copy'" [size]="14" /></button>
              </span>
            }
            <p class="muted">Entrégale la contraseña y el código por canales distintos. En su primer ingreso usará el código de su app.</p>
            <div class="c-actions"><button class="primary" (click)="closeCreated()">Listo, ya lo escaneó</button></div>
          </div>
        </section>
      }

      @if (editing(); as e) {
        <section class="card">
          <form class="editor" (submit)="$event.preventDefault(); submit()">
            @if (e.kind === 'new') {
              <h2>Usuario nuevo</h2>
              <label class="field">
                Usuario
                <input name="username" [value]="username()" (input)="username.set($any($event.target).value.trim().toLowerCase())" autocomplete="off" spellcheck="false" placeholder="maria" maxlength="32" />
                <span class="hint" [class.bad]="username() && !userOk()">Minúsculas, números, punto o guion; empieza con una letra (2 a 32).</span>
              </label>
              <fieldset class="roles">
                <legend>Rol</legend>
                @for (r of roles; track r.id) {
                  <label class="role" [class.on]="role() === r.id">
                    <input type="radio" name="role" [value]="r.id" [checked]="role() === r.id" (change)="role.set(r.id)" />
                    <span><strong>{{ r.title }}</strong><span class="muted">{{ r.what }}</span></span>
                  </label>
                }
              </fieldset>
            } @else {
              <h2>Contraseña nueva para {{ e.user }}</h2>
              <p class="muted">Se cierran sus sesiones abiertas y se le quita el bloqueo si tenía uno.</p>
            }
            <label class="field">
              Contraseña
              <div class="secret">
                <input name="password" [value]="password()" (input)="setPassword($any($event.target).value)" [type]="show() ? 'text' : 'password'" autocomplete="new-password" spellcheck="false" />
                <button type="button" class="ghost sm" (click)="show.set(!show())" [attr.aria-label]="show() ? 'Ocultar' : 'Mostrar'"><hangar-icon name="eye" [size]="15" /></button>
                <button type="button" class="ghost sm" (click)="generate()">Generar</button>
              </div>
              <span class="hint" [class.bad]="password() && password().length < minPassword">Mínimo {{ minPassword }} caracteres.{{ generated() && editing()?.kind === 'password' ? ' Cópiala antes de guardar: no se vuelve a mostrar.' : '' }}</span>
            </label>
            <div class="ed-actions">
              <button type="button" class="ghost" (click)="cancel()">Cancelar</button>
              <button type="submit" class="primary" [disabled]="busy() || !formOk()">
                @if (busy()) {<span class="spinner"></span>}
                {{ e.kind === 'new' ? 'Crear usuario' : 'Cambiar contraseña' }}
              </button>
            </div>
            <p class="help">Pide tu código TOTP. Queda en Accesos.</p>
          </form>
        </section>
      }

      <section class="card">
        <ul class="users">
          @for (u of users(); track u.username) {
            <li class="u" [class.busy]="busyUser() === u.username">
              <div class="u-main">
                <div class="u-head">
                  <span class="avatar" aria-hidden="true">{{ u.username[0]!.toUpperCase() }}</span>
                  <strong class="name">{{ u.username }}</strong>
                  @if (u.me) {<span class="tag">tú</span>}
                  @if (u.locked) {<span class="pill bad" [title]="'Hasta ' + when(u.locked_until!)">Bloqueado</span>}
                  @if (u.totp_pending) {<span class="pill warn">2FA sin estrenar</span>}
                </div>
                <div class="u-meta muted">
                  {{ u.last_login ? 'Último ingreso ' + ago(u.last_login) : 'Nunca ha entrado' }} · creado {{ ago(u.created_at) }}
                </div>
              </div>
              <div class="u-ctl">
                <label class="sr-only" [for]="'role-' + u.username">Rol de {{ u.username }}</label>
                <select [id]="'role-' + u.username" [value]="u.role" [disabled]="u.me || !!busyUser()" (change)="changeRole(u, $any($event.target))" [title]="u.me ? 'Tu propio rol se cambia desde el servidor' : ''">
                  @for (r of roles; track r.id) {
                    <option [value]="r.id" [selected]="u.role === r.id">{{ r.title }}</option>
                  }
                </select>
                <button class="ghost sm" (click)="startPassword(u)" [disabled]="!!busyUser()" title="Contraseña nueva"><hangar-icon name="key" [size]="15" /><span class="lbl">Contraseña</span></button>
                <button class="ghost sm" (click)="resetTotp(u)" [disabled]="u.me || !!busyUser()" [title]="u.me ? 'Tu 2FA se cambia desde el servidor' : '2FA nuevo'"><hangar-icon name="shield" [size]="15" /><span class="lbl">2FA nuevo</span></button>
                <button class="danger-ghost sm" (click)="remove(u)" [disabled]="u.me || !!busyUser()" [attr.aria-label]="'Quitar a ' + u.username" [title]="u.me ? 'No puedes quitarte a ti mismo' : 'Quitar'"><hangar-icon name="trash" [size]="15" /></button>
              </div>
            </li>
          } @empty {
            @if (!loading()) {<li class="empty">Sin usuarios.</li>}
          }
        </ul>
      </section>

      <details class="roles-help card">
        <summary>Qué puede hacer cada rol</summary>
        <dl>
          @for (r of roles; track r.id) {
            <dt>{{ r.title }}</dt><dd>{{ r.what }}</dd>
          }
        </dl>
      </details>
      <p class="foot muted">
        También por comando, en el servidor: <span class="mono">sudo hangar panel user list | add | remove | password | reset-totp</span>. Desde ahí se cambian tu propio rol y tu 2FA, y se recupera el acceso si se pierde el del último admin.
      </p>
    </div>
  `,
  styles: `
    .page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; max-width: 1040px; }
    .users { list-style: none; margin: 0; padding: 0; }
    .u { display: flex; align-items: center; gap: 16px; padding: 14px 18px; }
    .u + .u { border-top: 1px solid var(--border); }
    .u.busy { background: var(--surface-2); }
    .u-main { flex: 1; min-width: 0; display: grid; gap: 4px; }
    .u-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .avatar { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; background: var(--surface-2); border: 1px solid var(--border-strong); font-size: 13px; font-weight: 650; color: var(--text-2); flex: none; }
    .name { font-size: 15px; font-weight: 620; overflow-wrap: anywhere; }
    .u-meta { font-size: 13px; padding-left: 36px; }
    .u-ctl { display: flex; align-items: center; gap: 4px; flex: none; }
    .u-ctl select { margin-right: 6px; min-width: 116px; }
    .editor { display: grid; gap: 14px; padding: 16px 20px; max-width: 640px; }
    .editor h2 { margin: 0; font-size: 15px; font-weight: 620; }
    .editor p { margin: 0; }
    .hint { font-weight: 400; color: var(--muted); }
    .hint.bad { color: var(--bad); }
    .secret { display: flex; align-items: center; gap: 4px; }
    .secret input { flex: 1; font-family: var(--mono); }
    .ed-actions { display: flex; gap: 8px; }
    .help { margin: 0; }
    .roles { border: 0; margin: 0; padding: 0; display: grid; gap: 6px; }
    .roles legend { font-size: 12.5px; font-weight: 560; color: var(--text-2); margin-bottom: 6px; padding: 0; }
    .role { display: flex; gap: 10px; align-items: flex-start; padding: 9px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); cursor: pointer; }
    .role.on { border-color: var(--focus); background: color-mix(in srgb, var(--focus) 6%, transparent); }
    .role input { margin-top: 3px; padding: 0; }
    .role > span { display: grid; gap: 2px; font-size: 13.5px; }
    .created { display: flex; gap: 22px; padding: 18px 20px; align-items: flex-start; border-color: color-mix(in srgb, var(--focus) 45%, var(--border)); }
    .c-qr { background: #fff; border-radius: var(--radius-sm); padding: 8px; flex: none; line-height: 0; }
    .c-body { display: grid; gap: 8px; min-width: 0; }
    .c-body h2 { margin: 0; font-size: 16px; }
    .c-body p { margin: 0; max-width: 64ch; line-height: 1.5; }
    .c-actions { margin-top: 6px; }
    .valbox { display: flex; align-items: center; gap: 4px; min-width: 0; max-width: 520px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 2px 2px 2px 10px; }
    .valbox code { flex: 1; min-width: 0; font: 13px/1.5 var(--mono); color: var(--text); white-space: normal; overflow-wrap: anywhere; }
    .valbox button { flex: none; }
    .roles-help { padding: 12px 18px; }
    .roles-help summary { cursor: pointer; font-weight: 560; color: var(--text-2); }
    .roles-help dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 12px 0 2px; font-size: 13.5px; }
    .roles-help dt { font-weight: 620; }
    .roles-help dd { margin: 0; color: var(--text-2); }
    .foot { font-size: 13px; margin: 0; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    @media (max-width: 720px) {
      .topbar { flex-wrap: wrap; }
      .u { flex-direction: column; align-items: stretch; gap: 10px; padding: 14px; }
      .u-meta { padding-left: 36px; }
      .u-ctl { flex-wrap: wrap; }
      .u-ctl select { flex: 1; }
      .u-ctl .lbl { display: none; }
      .created { flex-direction: column; align-items: center; }
      .roles-help dl { grid-template-columns: 1fr; }
    }
  `,
})
export class UsersPage implements OnInit {
  private readonly api = inject(Api);
  private readonly dialogs = inject(Dialogs);
  private readonly toasts = inject(Toasts);
  protected readonly roles = ROLES;
  protected readonly minPassword = MIN_PASSWORD;
  protected readonly ago = ago;
  protected readonly when = when;

  protected readonly users = signal<PanelUserRow[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal('');
  protected readonly editing = signal<Editing | null>(null);
  protected readonly created = signal<{ title: string; totp: NewTotp; password?: string } | null>(null);
  protected readonly username = signal('');
  protected readonly role = signal<Role>('lector');
  protected readonly password = signal('');
  protected readonly generated = signal(false);
  protected readonly show = signal(false);
  protected readonly busy = signal(false);
  protected readonly busyUser = signal('');
  protected readonly copied = signal('');
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly userOk = computed(() => USER.test(this.username()));
  protected readonly formOk = computed(() => this.password().length >= MIN_PASSWORD && (this.editing()?.kind !== 'new' || this.userOk()));

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      this.users.set(await this.api.users());
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected grouped(secret: string): string {
    return secret.replace(/(.{4})/g, '$1 ').trim();
  }

  protected startNew(): void {
    this.resetForm();
    this.editing.set({ kind: 'new' });
  }

  protected startPassword(u: PanelUserRow): void {
    this.resetForm();
    this.editing.set({ kind: 'password', user: u.username });
  }

  protected cancel(): void {
    this.editing.set(null);
    this.resetForm();
  }

  private resetForm(): void {
    this.username.set('');
    this.role.set('lector');
    this.password.set('');
    this.generated.set(false);
    this.show.set(false);
  }

  protected setPassword(v: string): void {
    this.password.set(v);
    this.generated.set(false);
  }

  protected generate(): void {
    this.password.set(generatePassword());
    this.generated.set(true);
    this.show.set(true);
  }

  async submit(): Promise<void> {
    const e = this.editing();
    if (!e || !this.formOk() || this.busy()) return;
    this.busy.set(true);
    try {
      if (e.kind === 'new') {
        const t = await this.api.act<NewTotp>('/api/users', { username: this.username(), role: this.role(), password: this.password() }, 'Crear un usuario necesita tu código TOTP.');
        if (!t) return;
        this.created.set({ title: `Usuario ${t.username} creado`, totp: t, ...(this.generated() ? { password: this.password() } : {}) });
      } else {
        const r = await this.api.send('PUT', `/api/users/${encodeURIComponent(e.user)}/password`, { password: this.password() }, 'Cambiar una contraseña necesita tu código TOTP.');
        if (r === undefined) return;
        this.toasts.show('ok', `Contraseña de ${e.user} cambiada`);
      }
      this.editing.set(null);
      this.resetForm();
      await this.load();
    } catch (err) {
      this.toasts.show('bad', e.kind === 'new' ? 'No se pudo crear el usuario' : 'No se pudo cambiar la contraseña', errorText(err));
    } finally {
      this.busy.set(false);
    }
  }

  async changeRole(u: PanelUserRow, select: HTMLSelectElement): Promise<void> {
    const role = select.value as Role;
    if (role === u.role) return;
    const ok = await this.dialogs.confirm({
      title: `Cambiar el rol de ${u.username}`,
      body: `Pasa de ${ROLE_TITLE[u.role]} a ${ROLE_TITLE[role]}. Si tiene una sesión abierta, el cambio vale desde su próxima acción.`,
      points: [{ text: ROLES.find((r) => r.id === role)!.what }],
      confirmText: 'Cambiar rol',
      icon: 'users',
    });
    if (!ok) {
      select.value = u.role;
      return;
    }
    await this.run(u, `Rol de ${u.username}: ${ROLE_TITLE[role]}`, () => this.api.send('PUT', `/api/users/${encodeURIComponent(u.username)}/role`, { role }, 'Cambiar un rol necesita tu código TOTP.'), () => (select.value = u.role));
  }

  async resetTotp(u: PanelUserRow): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `2FA nuevo para ${u.username}`,
      body: 'Para cuando perdió o cambió el celular. Su código actual deja de servir y se cierran sus sesiones. Te mostraremos el QR nuevo una sola vez.',
      confirmText: 'Dar un 2FA nuevo',
      danger: true,
      icon: 'shield',
    });
    if (!ok) return;
    this.busyUser.set(u.username);
    try {
      const t = await this.api.act<NewTotp>(`/api/users/${encodeURIComponent(u.username)}/totp`, {}, 'Dar un 2FA nuevo necesita tu código TOTP.');
      if (!t) return;
      this.created.set({ title: `2FA nuevo para ${t.username}`, totp: t });
      await this.load();
    } catch (e) {
      this.toasts.show('bad', 'No se pudo cambiar el 2FA', errorText(e));
    } finally {
      this.busyUser.set('');
    }
  }

  async remove(u: PanelUserRow): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `Quitar a ${u.username}`,
      body: 'Deja de poder entrar al panel y se cierran sus sesiones. Lo que hizo sigue en la auditoría.',
      confirmText: 'Quitar usuario',
      danger: true,
      typeToConfirm: u.username,
      icon: 'trash',
    });
    if (!ok) return;
    await this.run(u, `${u.username} ya no tiene acceso`, () => this.api.send('DELETE', `/api/users/${encodeURIComponent(u.username)}`, {}, 'Quitar un usuario necesita tu código TOTP.'));
  }

  private async run(u: PanelUserRow, done: string, call: () => Promise<unknown>, undo?: () => void): Promise<void> {
    this.busyUser.set(u.username);
    try {
      if ((await call()) === undefined) {
        undo?.();
        return;
      }
      this.toasts.show('ok', done);
      await this.load();
    } catch (e) {
      undo?.();
      this.toasts.show('bad', 'No se pudo', errorText(e));
    } finally {
      this.busyUser.set('');
    }
  }

  protected closeCreated(): void {
    this.created.set(null);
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
