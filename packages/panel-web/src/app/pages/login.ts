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
        <div class="deco" aria-hidden="true"><i class="blob b1"></i><i class="blob b2"></i><svg class="arcs" viewBox="0 0 640 360" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M40 360a280 280 0 0 1 560 0" /><path d="M90 360a230 230 0 0 1 460 0" /><path d="M140 360a180 180 0 0 1 360 0" /><path d="M190 360a130 130 0 0 1 260 0" /><path d="M240 360a80 80 0 0 1 160 0" /><path d="M320 80v280M180 140l140 220M460 140 320 360" stroke-dasharray="3 7" /></svg></div>
        <div class="float f1" aria-hidden="true"><span class="fdot"></span><span><strong>api-tienda</strong> · prod</span><em>en línea</em></div>
        <div class="float f2" aria-hidden="true"><span class="fic">✓</span><span>Deploy listo en 38 s</span></div>
        <div class="logo">
          <svg viewBox="0 0 32 32" width="34" height="34" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" /><stop offset="1" stop-color="#ffe2cc" /></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#lg)" /><path d="M6 21 16 9l10 12h-4l-6-7-6 7z" fill="#ea580c" /><rect x="9" y="22.5" width="14" height="2.5" rx="1" fill="#ea580c" opacity=".75" /></svg>
          <span>Hangar</span>
        </div>
        <div class="pitch">
          <h2>El panel de tu servidor</h2>
          <p>Estado de las apps, releases, logs en vivo, backups y auditoría, en un solo lugar.</p>
          <ul>
            <li><hangar-icon name="shield" [size]="16" /> Solo accesible por tu red de Tailscale</li>
            <li><hangar-icon name="lock" [size]="16" /> Contraseña y código de verificación obligatorio</li>
            <li><hangar-icon name="audit" [size]="16" /> Cada acción queda en la auditoría</li>
          </ul>
        </div>
        <span class="by">by The Difference</span>
      </aside>

      <main class="formside">
        <div class="box">
          @if (step() === 'password') {
            <span class="step">Paso 1 de 2</span>
            <h1>Ingresar</h1>
            <p class="muted sub">Usa tu usuario del panel.</p>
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
            <span class="step">Paso 2 de 2</span>
            <h1>Código de verificación</h1>
            <p class="muted sub">Escribe el código de 6 dígitos de tu app de autenticación.</p>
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
    .split { min-height: 100vh; display: grid; grid-template-columns: minmax(380px, 0.9fr) 1.1fr; }
    .brandside { position: relative; overflow: hidden; isolation: isolate; background: linear-gradient(150deg, #ff8a3d 0%, #ea580c 45%, #b8380a 100%); color: #ffe9da; padding: 40px 44px; display: flex; flex-direction: column; }
    .brandside > * { position: relative; }
    .deco { position: absolute !important; inset: 0; z-index: -1; pointer-events: none; }
    .deco::before { content: ''; position: absolute; inset: 0; background-image: radial-gradient(circle at 1px 1px, rgba(255, 255, 255, 0.22) 1.2px, transparent 0); background-size: 22px 22px; mask-image: linear-gradient(160deg, #000 0%, transparent 70%); }
    .deco .blob { position: absolute; border-radius: 50%; filter: blur(50px); }
    .deco .b1 { width: 420px; height: 420px; left: -120px; top: -140px; background: rgba(253, 224, 71, 0.45); animation: drift-a 18s ease-in-out infinite alternate; }
    .deco .b2 { width: 380px; height: 380px; right: -120px; bottom: -120px; background: rgba(244, 63, 94, 0.35); animation: drift-b 22s ease-in-out infinite alternate; }
    .deco .arcs { position: absolute; left: -10%; bottom: -6%; width: 120%; color: #fff; opacity: 0.16; }
    .float { position: absolute !important; display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 12px; background: rgba(255, 255, 255, 0.95); color: #2a1a10; font-size: 13px; box-shadow: 0 18px 40px -12px rgba(80, 20, 0, 0.45); animation: bob 6s ease-in-out infinite; }
    .float em { font-style: normal; font-size: 11.5px; font-weight: 700; color: #067a5b; background: #dcf5ec; padding: 1px 8px; border-radius: 999px; }
    .f1 { right: 40px; top: 120px; }
    .f2 { right: 96px; top: 186px; animation-delay: -3s; }
    .fdot { width: 9px; height: 9px; border-radius: 50%; background: #12b886; box-shadow: 0 0 0 4px rgba(18, 184, 134, 0.2); }
    .fic { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: #ea580c; color: #fff; font-size: 12px; font-weight: 800; }
    @keyframes bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-8px); } }
    .box { animation: rise 0.5s var(--ease) both; }
    .logo { display: flex; align-items: center; gap: 12px; color: #fff; font-weight: 700; font-size: 19px; }
    .pitch { margin: auto 0; max-width: 400px; }
    .pitch h2 { color: #fff; font-size: 28px; line-height: 1.2; letter-spacing: -0.02em; font-weight: 680; }
    .pitch p { font-size: 15px; line-height: 1.55; margin: 12px 0 26px; color: #ffe4d2; }
    .pitch ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
    .pitch li { display: flex; align-items: center; gap: 10px; color: #fff4ec; }
    .pitch li hangar-icon { color: #fff; background: rgba(255, 255, 255, 0.18); border-radius: 8px; padding: 5px; box-sizing: content-box; }
    .by { font-size: 12px; color: #ffd9c0; }
    .formside { display: grid; place-items: center; padding: 32px; background: var(--bg); }
    .box { width: 360px; max-width: 100%; }
    .step { font-size: 12px; font-weight: 600; color: var(--accent-ink); background: color-mix(in srgb, var(--accent) 18%, transparent); padding: 2px 8px; border-radius: 999px; }
    h1 { font-size: 26px; margin-top: 14px; }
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
