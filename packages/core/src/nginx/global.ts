/** /etc/nginx/conf.d/hangar.conf: server_tokens, map de WebSockets y zonas limit_req. */
import { readText } from '../fsx';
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

/** Contenido de conf.d/hangar.conf. Omite server_tokens si nginx.conf ya lo fija (evita el duplicado). */
export async function renderGlobalConf(sys: Sys, zones: LimitZone[]): Promise<string> {
  const nginxConf = (await readText(sys.paths.join('etc/nginx/nginx.conf'))) ?? '';
  const serverTokens = !/^\s*server_tokens\s/m.test(nginxConf);
  return render(sys, 'nginx/hangar-global.conf', { zones, serverTokens });
}
