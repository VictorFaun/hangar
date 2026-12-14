import { Component, signal } from '@angular/core';

interface PublicConfig {
  apiUrl?: string;
}

interface ApiInfo {
  entorno?: string;
  version?: string;
}

/**
 * Lee assets/config.json, que Hangar escribe en cada deploy con los valores del entorno
 * (`public_config` del registro), y llama a la API del mismo entorno.
 */
@Component({
  selector: 'app-root',
  template: `
    <main>
      <h1>demo-web</h1>
      <p id="estado">{{ estado() }}</p>
    </main>
  `,
  styles: `
    main { font-family: system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1rem; }
  `,
})
export class App {
  readonly estado = signal('Cargando configuración…');

  constructor() {
    void this.cargar();
  }

  private async cargar(): Promise<void> {
    try {
      const config = (await (await fetch('assets/config.json', { cache: 'no-store' })).json()) as PublicConfig;
      if (!config.apiUrl) {
        this.estado.set('config.json no tiene apiUrl');
        return;
      }
      const api = (await (await fetch(config.apiUrl)).json()) as ApiInfo;
      this.estado.set(`API ${config.apiUrl}: entorno ${api.entorno ?? '?'}, versión ${api.version ?? '?'}`);
    } catch (err) {
      this.estado.set(`Error: ${(err as Error).message}`);
    }
  }
}
