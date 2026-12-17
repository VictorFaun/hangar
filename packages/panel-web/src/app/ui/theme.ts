import { Injectable, signal } from '@angular/core';

type Theme = 'light' | 'dark';
const KEY = 'hangar-theme';

/** Tema oscuro (por defecto) o claro, el que eligió la persona (se guarda en el navegador). */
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
    // Consola grafito: el oscuro es el tema base (D-087); el claro queda a un clic y se recuerda.
    return 'dark';
  }

  private apply(t: Theme): void {
    document.documentElement.dataset['theme'] = t;
  }
}
