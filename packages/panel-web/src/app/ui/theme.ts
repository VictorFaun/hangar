import { Injectable, signal } from '@angular/core';

type Theme = 'light' | 'dark';
const KEY = 'hangar-theme';

/** Tema claro u oscuro: el del sistema, o el que eligió la persona (se guarda en el navegador). */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.initial());

  constructor() {
    this.apply(this.theme());
  }

  toggle(): void {
    const next: Theme = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* sin almacenamiento: solo dura esta visita */
    }
    this.apply(next);
  }

  private initial(): Theme {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      /* ignorado */
    }
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  private apply(t: Theme): void {
    document.documentElement.dataset['theme'] = t;
  }
}
