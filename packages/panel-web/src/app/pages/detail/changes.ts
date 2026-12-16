import { Component, input, signal } from '@angular/core';
import type { PlannedChange } from '../../types';
import { Icon } from '../../ui/icon';

/** Líneas de un diff con su clase (+ verde, - rojo). */
export function diffLines(diff: string): { cls: string; text: string }[] {
  return diff.split('\n').map((l) => ({ cls: l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '', text: l }));
}

export const ACTION_TEXT: Record<string, string> = { write: 'Escribe', mkdir: 'Crea carpeta', symlink: 'Enlaza', remove: 'Quita', move: 'Mueve', exec: 'Ejecuta', chmod: 'Permisos', sql: 'Base de datos', other: 'Otro' };

/** Lista de cambios planeados (de un apply en seco), con el diff de cada archivo. */
@Component({
  selector: 'hangar-changes',
  imports: [Icon],
  template: `
    @for (c of changes(); track $index) {
      <div class="change">
        <div class="c-line" (click)="c.diff && toggle($index)" [class.has-diff]="!!c.diff">
          <span class="c-act">{{ actionText[c.action] ?? c.action }}</span>
          <span class="mono c-target">{{ c.target }}</span>
          @if (c.detail) {
            <span class="faint c-detail">{{ c.detail }}</span>
          }
          @if (c.diff) {
            <hangar-icon name="chevron" [size]="14" class="faint chev" [class.open]="open().has($index)" />
          }
        </div>
        @if (c.diff && open().has($index)) {
          <pre class="diff">@for (l of lines(c.diff); track $index) {<span [class]="l.cls">{{ l.text }}</span>}</pre>
        }
      </div>
    } @empty {
      <div class="empty">Sin cambios: todo está al día.</div>
    }
  `,
  styles: `
    .change { border-top: 1px solid var(--border); }
    .c-line { display: flex; align-items: center; gap: 12px; padding: 10px 20px; }
    .c-line.has-diff { cursor: pointer; }
    .c-line.has-diff:hover { background: var(--surface-hover); }
    .c-act { min-width: 110px; font-size: 12.5px; font-weight: 650; color: var(--accent-ink); }
    .c-target { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .c-detail { font-size: 12.5px; }
    .chev { margin-left: auto; transition: transform 0.12s; }
    .chev.open { transform: rotate(90deg); }
  `,
})
export class ChangesList {
  readonly changes = input.required<PlannedChange[]>();
  protected readonly open = signal(new Set<number>([0]));
  protected readonly actionText = ACTION_TEXT;
  protected readonly lines = diffLines;

  toggle(i: number): void {
    const s = new Set(this.open());
    if (s.has(i)) s.delete(i);
    else s.add(i);
    this.open.set(s);
  }
}
