import { Injectable, signal } from '@angular/core';

/** Ancho desde el que el panel usa la versión para celular (D-086). */
export const MOBILE_QUERY = '(max-width: 760px)';

/**
 * Tamaño de pantalla. En el celular el panel muestra todo lo de lectura y las acciones del
 * nivel 2; la administración (nivel 3) queda para el computador. Es una decisión de uso, no de
 * seguridad: panel-api exige rol y código TOTP igual.
 */
@Injectable({ providedIn: 'root' })
export class Viewport {
  private readonly query = typeof matchMedia === 'function' ? matchMedia(MOBILE_QUERY) : undefined;
  readonly mobile = signal(this.query?.matches ?? false);

  constructor() {
    this.query?.addEventListener('change', (e) => this.mobile.set(e.matches));
  }
}
