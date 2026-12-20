import { Component, computed, inject, signal, type OnInit } from '@angular/core';
import { Api, errorText } from '../api';
import { ago, when } from '../format';
import type { CheckLevel, ServerReport } from '../types';
import { copyText } from '../ui/clipboard';
import { Icon } from '../ui/icon';
import { Toasts } from '../ui/toasts';

const LEVEL_RANK: Record<CheckLevel, number> = { error: 0, warning: 1, ok: 2 };

/**
 * Estado del servidor (D-111): la revisión de doctor arriba (lo corto) y el informe completo abajo
 * (lo de `hangar report`), los dos listos para copiar y mandar cuando algo falla.
 */
@Component({
  selector: 'hangar-status',
  imports: [Icon],
  template: `
    <header class="topbar">
      <div class="titles">
        <h1>Estado</h1>
        <div class="sub">La revisión del servidor y un informe completo para revisar o compartir. No incluye contraseñas, llaves ni valores de .env.</div>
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
      @if (report(); as r) {
        <section class="card verdict" [class.bad]="r.counts.errors > 0" [class.warn]="r.counts.errors === 0 && r.counts.warnings > 0">
          <div class="v-main">
            <span class="v-glyph" aria-hidden="true"></span>
            <div class="v-text">
              <strong>{{ headline() }}</strong>
              <span class="muted">
                {{ r.counts.errors }} {{ r.counts.errors === 1 ? 'problema' : 'problemas' }} · {{ r.counts.warnings }} {{ r.counts.warnings === 1 ? 'aviso' : 'avisos' }} · {{ r.counts.ok }} bien ·
                <span [title]="when(r.generated_at)">revisado {{ ago(r.generated_at) }}</span>
              </span>
            </div>
          </div>
          <div class="v-act">
            <button (click)="copy('summary', r.summary)"><hangar-icon [name]="copied() === 'summary' ? 'check' : 'copy'" [size]="15" />{{ copied() === 'summary' ? 'Copiado' : 'Copiar resumen' }}</button>
            <button class="primary" (click)="copy('full', r.text)"><hangar-icon [name]="copied() === 'full' ? 'check' : 'copy'" [size]="15" />{{ copied() === 'full' ? 'Copiado' : 'Copiar informe completo' }}</button>
          </div>
        </section>

        <section class="card">
          <div class="card-head">
            <div>
              <h2>Revisión</h2>
              <span class="hint">Lo mismo que <span class="mono">sudo hangar doctor</span>; cron la corre cada hora y avisa si algo falla</span>
            </div>
          </div>
          <ul class="checks">
            @for (c of problems(); track $index) {
              <li [class]="c.level">
                <span class="pill plain-dot {{ c.level === 'error' ? 'bad' : 'warn' }}" [attr.aria-label]="c.level === 'error' ? 'problema' : 'aviso'"></span>
                <span>{{ c.message }}</span>
              </li>
            }
            @if (!problems().length) {
              <li class="ok"><span class="pill ok" aria-label="bien"></span><span>Nada que revisar.</span></li>
            }
          </ul>
          <button class="more" (click)="showOk.set(!showOk())" [attr.aria-expanded]="showOk()">
            <hangar-icon name="chevron" [size]="12" [class.open]="showOk()" />
            {{ showOk() ? 'Ocultar' : 'Ver' }} las {{ okChecks().length }} revisiones que están bien
          </button>
          @if (showOk()) {
            <ul class="checks oks">
              @for (c of okChecks(); track $index) {
                <li class="ok"><span class="pill ok" aria-label="bien"></span><span>{{ c.message }}</span></li>
              }
            </ul>
          }
        </section>

        <section class="card">
          <div class="card-head">
            <div>
              <h2>Informe completo</h2>
              <span class="hint">Lo mismo que <span class="mono">sudo hangar report</span>: revisión, apps, deploys, backups y errores de la semana</span>
            </div>
            <button class="sm" (click)="copy('full2', r.text)"><hangar-icon [name]="copied() === 'full2' ? 'check' : 'copy'" [size]="14" />{{ copied() === 'full2' ? 'Copiado' : 'Copiar' }}</button>
          </div>
          <pre class="report">{{ r.text }}</pre>
        </section>
      } @else if (!error()) {
        <div class="loading-box">
          <span class="spinner"></span>
          <span class="muted">Revisando el servidor: servicios, certificados, healthchecks y backups. Tarda unos segundos.</span>
        </div>
        <div class="skeleton" style="height: 260px"></div>
      }
    </div>
  `,
  styles: `
    .page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; max-width: 1040px; }
    .verdict { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding: 16px 18px; border-color: color-mix(in srgb, var(--ok-dot) 40%, var(--border)); }
    .verdict.warn { border-color: color-mix(in srgb, var(--warn-dot) 50%, var(--border)); background: var(--warn-bg); }
    .verdict.bad { border-color: color-mix(in srgb, var(--bad-dot) 45%, var(--border)); background: var(--bad-bg); }
    .v-main { display: flex; align-items: center; gap: 14px; min-width: 0; }
    .v-glyph { width: 14px; height: 14px; border-radius: 50%; background: var(--ok-dot); flex: none; }
    .verdict.warn .v-glyph { border-radius: 0; width: 16px; background: var(--warn-dot); clip-path: polygon(50% 0, 100% 100%, 0 100%); }
    .verdict.bad .v-glyph { border-radius: 2px; width: 12px; height: 12px; background: var(--bad-dot); transform: rotate(45deg); }
    .v-text { display: grid; gap: 2px; }
    .v-text strong { font-size: 16px; font-weight: 650; }
    .v-act { display: flex; gap: 8px; flex-wrap: wrap; }
    .checks { list-style: none; margin: 0; padding: 6px 0; }
    .checks li { display: flex; gap: 12px; align-items: baseline; padding: 8px 18px; color: var(--text); }
    .checks li .pill { flex: none; transform: translateY(1px); }
    .checks li.error { background: var(--bad-bg); }
    .checks li + li.error, .checks li + li.warning { border-top: 1px solid var(--border); }
    .checks.oks { border-top: 1px solid var(--border); }
    .checks.oks li { color: var(--text-2); padding: 5px 18px; }
    .plain-dot { padding: 0; }
    .more { display: flex; align-items: center; gap: 6px; width: 100%; justify-content: flex-start; border: 0; border-top: 1px solid var(--border); border-radius: 0 0 var(--radius) var(--radius); background: transparent; color: var(--muted); padding: 10px 18px; font-weight: 560; }
    .more:hover { background: var(--surface-hover); color: var(--text); }
    .more hangar-icon { transition: transform 0.15s ease; }
    .more hangar-icon.open { transform: rotate(90deg); }
    .report { margin: 0; padding: 14px 18px; max-height: 560px; overflow: auto; font: 12.5px/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-2); background: var(--surface-2); border-radius: 0 0 var(--radius) var(--radius); }
    .loading-box { display: flex; gap: 12px; align-items: center; }
    @media (prefers-reduced-motion: reduce) {
      .more hangar-icon { transition: none; }
    }
    @media (max-width: 720px) {
      .topbar { flex-wrap: wrap; }
      .v-act { width: 100%; }
      .v-act button { flex: 1; }
    }
  `,
})
export class StatusPage implements OnInit {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  protected readonly ago = ago;
  protected readonly when = when;

  protected readonly report = signal<ServerReport | null>(null);
  protected readonly error = signal('');
  protected readonly loading = signal(false);
  protected readonly showOk = signal(false);
  protected readonly copied = signal('');
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly problems = computed(() =>
    (this.report()?.doctor.checks ?? []).filter((c) => c.level !== 'ok').sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]),
  );
  protected readonly okChecks = computed(() => (this.report()?.doctor.checks ?? []).filter((c) => c.level === 'ok'));
  protected readonly headline = computed(() => {
    const c = this.report()?.counts;
    if (!c) return '';
    if (c.errors > 0) return c.errors === 1 ? 'Hay un problema que revisar' : `Hay ${c.errors} problemas que revisar`;
    if (c.warnings > 0) return c.warnings === 1 ? 'Todo funciona, con un aviso' : `Todo funciona, con ${c.warnings} avisos`;
    return 'Todo en orden';
  });

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.report.set(await this.api.report());
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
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
