import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, errorText } from '../api';

@Component({
  selector: 'hangar-login',
  template: `
    <div class="wrap">
      <div class="box card">
        <div class="logo">
          <svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#1f2a44" /><path d="M6 21 16 9l10 12h-4l-6-7-6 7z" fill="#f5b642" /><rect x="9" y="22" width="14" height="2.5" rx="1" fill="#f5b642" /></svg>
        </div>
        @if (step() === 'password') {
          <h1>Ingresar al panel</h1>
          <p class="muted sub">Servidor privado: solo accesible por Tailscale.</p>
          @if (expired) {
            <div class="notice">Tu sesión venció. Vuelve a ingresar.</div>
          }
          <form (submit)="submitPassword($event)">
            <label class="field">Usuario <input #user name="username" autocomplete="username" required maxlength="32" autofocus /></label>
            <label class="field">Contraseña <input #pass name="password" type="password" autocomplete="current-password" required maxlength="256" /></label>
            @if (error()) {
              <div class="error-box">{{ error() }}</div>
            }
            <button class="primary" [disabled]="busy()">{{ busy() ? 'Verificando…' : 'Continuar' }}</button>
          </form>
        } @else {
          <h1>Código de verificación</h1>
          <p class="muted sub">Escribe el código de 6 dígitos de tu app de autenticación.</p>
          <form (submit)="submitCode($event)">
            <input #code class="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="000000" />
            @if (error()) {
              <div class="error-box">{{ error() }}</div>
            }
            <button class="primary" [disabled]="busy()">{{ busy() ? 'Verificando…' : 'Ingresar' }}</button>
            <button type="button" class="ghost" (click)="restart()">Volver</button>
          </form>
        }
      </div>
      <p class="faint foot">Hangar · 5 intentos fallidos bloquean la cuenta por 15 minutos</p>
    </div>
  `,
  styles: `
    .wrap { min-height: 100vh; display: grid; place-content: center; justify-items: center; gap: 18px; padding: 24px;
      background: radial-gradient(1200px 500px at 50% -10%, #e6ebf5 0%, var(--bg) 60%); }
    .box { width: 360px; padding: 32px 30px 28px; box-shadow: 0 10px 30px rgba(20, 30, 60, 0.08); }
    .logo { margin-bottom: 18px; }
    .sub { margin: 6px 0 20px; }
    form { display: grid; gap: 14px; }
    .code { font: 600 26px/1 var(--mono); letter-spacing: 0.4em; text-align: center; padding: 12px; }
    .foot { font-size: 12px; margin: 0; }
    .notice { margin: 0 0 14px; }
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
