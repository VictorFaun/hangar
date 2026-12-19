/** /etc/nginx/conf.d/hangar.conf: server_tokens, map de WebSockets y zonas limit_req. */
import path from 'node:path';
import { listDir, readText } from '../fsx';
import { limitReqZone } from '../naming';
import type { ResolvedApp, ResolvedEnv } from '../config/types';
import { render } from '../templates';
import type { Sys } from '../sys';

export interface LimitZone {
  name: string;
  rate: string;
}

/** Zona de una ruta con su propio rate_limit: `<zona>_l<n>`. */
export function locationZoneName(u: ResolvedEnv, index: number): string {
  return `${limitReqZone({ app: u.app, ...(u.component ? { component: u.component } : {}), env: u.env })}_l${index}`;
}

/** Zonas limit_req de todas las unidades: una por entorno con rate_limit y una por ruta con rate_limit propio. */
export function limitZones(apps: Iterable<ResolvedApp>): LimitZone[] {
  const zones: LimitZone[] = [];
  for (const app of apps) {
    for (const u of app.units) {
      if (u.nginx.rate_limit) zones.push({ name: limitReqZone({ app: u.app, ...(u.component ? { component: u.component } : {}), env: u.env }), rate: u.nginx.rate_limit });
      Object.entries(u.nginx.locations).forEach(([, loc], i) => {
        if (loc.rate_limit) zones.push({ name: locationZoneName(u, i), rate: loc.rate_limit });
      });
    }
  }
  return zones.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Contenido de conf.d/hangar.conf. Omite server_tokens y limit_req_status si nginx.conf u otro
 * archivo de conf.d ya los fija: dos en el mismo bloque http hacen fallar `nginx -t` (D-099).
 */
export async function renderGlobalConf(sys: Sys, zones: LimitZone[]): Promise<string> {
  const texts = [(await readText(sys.paths.join('etc/nginx/nginx.conf'))) ?? ''];
  for (const name of await listDir(sys.paths.nginxConfD)) {
    if (name.endsWith('.conf') && name !== 'hangar.conf') texts.push((await readText(path.join(sys.paths.nginxConfD, name))) ?? '');
  }
  const has = (directive: string) => texts.some((t) => new RegExp(`^\\s*${directive}\\s`, 'm').test(t));
  return render(sys, 'nginx/hangar-global.conf', { zones, serverTokens: !has('server_tokens'), limitReqStatus: !has('limit_req_status') });
}
