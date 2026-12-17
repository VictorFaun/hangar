import { Component, Injectable, inject, signal } from '@angular/core';
import { Icon } from './icon';

export interface Toast {
  id: number;
  kind: 'ok' | 'bad' | 'info';
  title: string;
  detail?: string;
}

/** Avisos breves del resultado de una acción. */
@Injectable({ providedIn: 'root' })
export class Toasts {
  readonly list = signal<Toast[]>([]);
  private next = 1;

  show(kind: Toast['kind'], title: string, detail?: string): void {
    const id = this.next++;
    this.list.update((l) => [...l, { id, kind, title, ...(detail ? { detail } : {}) }].slice(-4));
    setTimeout(() => this.dismiss(id), kind === 'bad' ? 9000 : 5000);
  }

  dismiss(id: number): void {
    this.list.update((l) => l.filter((t) => t.id !== id));
  }
}

@Component({
  selector: 'hangar-toasts',
  imports: [Icon],
  template: `
    <div class="stack" aria-live="polite">
      @for (t of toasts.list(); track t.id) {
        <div class="toast {{ t.kind }}" role="status">
          <span class="ic"><hangar-icon [name]="t.kind === 'ok' ? 'check' : t.kind === 'bad' ? 'alert' : 'clock'" /></span>
          <div class="txt">
            <strong>{{ t.title }}</strong>
            @if (t.detail) {
              <span>{{ t.detail }}</span>
            }
          </div>
          <button class="ghost sm" (click)="toasts.dismiss(t.id)" aria-label="Cerrar"><hangar-icon name="x" [size]="14" /></button>
        </div>
      }
    </div>
  `,
  styles: `
    .stack { position: fixed; right: 20px; bottom: 20px; z-index: 60; display: grid; gap: 10px; width: 360px; }
    .toast { display: flex; gap: 10px; align-items: flex-start; background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 11px 10px 11px 12px; box-shadow: var(--shadow-lg); animation: in 0.18s ease-out; }
    .ic { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; flex: none; }
    .ok .ic { background: var(--ok-bg); color: var(--ok); }
    .bad .ic { background: var(--bad-bg); color: var(--bad); }
    .info .ic { background: var(--idle-bg); color: var(--muted); }
    .txt { display: grid; gap: 2px; flex: 1; min-width: 0; padding-top: 1px; }
    .txt span { color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
    @keyframes in { from { transform: translateY(8px); opacity: 0; } }
    @media (max-width: 760px) { .stack { left: 12px; right: 12px; width: auto; bottom: calc(80px + env(safe-area-inset-bottom)); } }
  `,
})
export class ToastHost {
  protected readonly toasts = inject(Toasts);
}
