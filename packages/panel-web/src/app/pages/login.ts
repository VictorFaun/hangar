import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, errorText } from '../api';
import { Icon } from '../ui/icon';

@Component({
  selector: 'hangar-login',
  imports: [Icon],
  template: `
    <div class="split">
      <aside class="brandside">
        <div class="logo">
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M2.5 20.5V10L12 4l9.5 6v10.5" /><path d="M6.5 20.5v-7h11v7M6.5 17h11" /></svg>
          <span>Hangar</span>
        </div>
        <div class="pitch">
          <h2>El panel de tu servidor</h2>
          <p>Estado de las apps, releases, logs en vivo, backups y auditoría, en un solo lugar.</p>
          <ul>
            <li><hangar-icon name="shield" [size]="16" /> Solo accesible desde tu red autorizada</li>
            <li><hangar-icon name="lock" [size]="16" /> Contraseña y código de verificación obligatorio</li>
            <li><hangar-icon name="audit" [size]="16" /> Cada acción queda en la auditoría</li>
          </ul>
        </div>
        <span class="by">by The Difference</span>
      </aside>

      <main class="formside">
        <div class="box">
          @if (step() === 'password') {
            <h1>Ingresar</h1>
            <p class="muted sub">Paso 1 de 2 · Usa tu usuario del panel.</p>
            @if (expired) {
              <div class="notice"><hangar-icon name="clock" [size]="16" /> Tu sesión venció. Vuelve a ingresar.</div>
            }
            <form (submit)="submitPassword($event)">
              <label class="field">Usuario <input #user name="username" autocomplete="username" required maxlength="32" autofocus /></label>
              <label class="field">Contraseña <input #pass name="password" type="password" autocomplete="current-password" required maxlength="256" /></label>
              @if (error()) {
                <div class="error-box">{{ error() }}</div>
              }
              <button class="primary big" [disabled]="busy()">
                @if (busy()) {<span class="spinner"></span>}
                Continuar
              </button>
            </form>
          } @else {
            <h1>Código de verificación</h1>
            <p class="muted sub">Paso 2 de 2 · Escribe el código de 6 dígitos de tu app de autenticación.</p>
            <form (submit)="submitCode($event)">
              <input #code class="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="000000" />
              @if (error()) {
                <div class="error-box">{{ error() }}</div>
              }
              <button class="primary big" [disabled]="busy()">
                @if (busy()) {<span class="spinner"></span>}
                Ingresar
              </button>
              <button type="button" class="ghost" (click)="restart()">Volver</button>
            </form>
          }
          <p class="faint foot">5 intentos fallidos bloquean la cuenta por 15 minutos.</p>
        </div>
      </main>
    </div>
  `,
  styles: `
    .split { min-height: 100vh; display: grid; grid-template-columns: minmax(340px, 0.8fr) 1.2fr; }
    .brandside { background: var(--rail); border-right: 1px solid var(--border); color: var(--text-2); padding: 36px 40px; display: flex; flex-direction: column; }
    .logo { display: flex; align-items: center; gap: 10px; color: var(--text); font-weight: 650; font-size: 17px; }
    .pitch { margin: auto 0; max-width: 380px; }
    .pitch h2 { color: var(--text); font-size: 24px; line-height: 1.25; letter-spacing: -0.015em; font-weight: 620; }
    .pitch p { font-size: 14.5px; line-height: 1.55; margin: 10px 0 24px; color: var(--muted); }
    .pitch ul { list-style: none; padding: 0; margin: 0; display: grid; border: 1px solid var(--border); border-radius: var(--radius); }
    .pitch li { display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-top: 1px solid var(--border); font-size: 13.5px; }
    .pitch li:first-child { border-top: 0; }
    .pitch li hangar-icon { color: var(--ok); }
    .by { font-size: 12px; color: var(--faint); }
    .formside { display: grid; place-items: center; padding: 32px; background: var(--bg); }
    .box { width: 360px; max-width: 100%; }
    h1 { font-size: 24px; }
    .sub { margin: 6px 0 22px; }
    form { display: grid; gap: 14px; }
    input { padding: 9px 11px; }
    .big { padding: 10px 14px; }
    .code { font: 600 28px/1 var(--mono); letter-spacing: 0.45em; text-align: center; padding: 14px; }
    .foot { font-size: 12px; margin: 22px 0 0; }
    .notice { margin: 0 0 14px; align-items: center; }
    @media (max-width: 860px) { .split { grid-template-columns: 1fr; } .brandside { display: none; } }
  `,
})
export class LoginPage {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly step = signal<'password' | 'code'>('password');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly expired = inject(ActivatedRoute).snapshot.queryParamMap.has('vencida');
  private readonly user = viewChild<ElementRef<HTMLInputElement>>('user');
  private readonly pass = viewChild<ElementRef<HTMLInputElement>>('pass');
  private readonly code = viewChild<ElementRef<HTMLInputElement>>('code');

  async submitPassword(ev: Event): Promise<void> {
    ev.preventDefault();
    await this.run(async () => {
      await this.api.login(this.user()!.nativeElement.value.trim(), this.pass()!.nativeElement.value);
      this.step.set('code');
      setTimeout(() => this.code()?.nativeElement.focus());
    });
  }

  async submitCode(ev: Event): Promise<void> {
    ev.preventDefault();
    await this.run(async () => {
      await this.api.totp(this.code()!.nativeElement.value);
      await this.router.navigate(['/']);
    });
  }

  restart(): void {
    this.error.set('');
    this.step.set('password');
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await fn();
    } catch (e) {
      this.error.set(errorText(e));
      if (this.step() === 'code') this.step.set('password');
    } finally {
      this.busy.set(false);
    }
  }
}
