/**
 * Por dónde se entra al panel (D-098): por Tailscale (por defecto) o desde IP públicas fijas, con
 * un dominio propio y su certificado. En los dos modos hay dos barreras con la misma lista: el
 * allow/deny de Nginx y el filtro de red de panel-api. El login con contraseña y TOTP no cambia.
 */
import { isIP } from 'node:net';
import type { ServerConfig } from '../config/types';

export const TAILSCALE_NETWORKS = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'];
/** panel-api siempre acepta su propio proxy (Nginx en 127.0.0.1). */
export const LOOPBACK_NETWORKS = ['127.0.0.0/8', '::1/128'];

/** Rango más amplio aceptado: con menos bits, el panel queda casi abierto. */
const MIN_PREFIX = { 4: 16, 6: 32 } as const;

export type PanelAccessMode = 'tailscale' | 'ip';

export interface PanelAccess {
  mode: PanelAccessMode;
  /** Solo en modo ip. */
  domain?: string;
  /** Redes desde las que se entra (sin loopback), en formato CIDR. */
  networks: string[];
}

/** "203.0.113.9" → "203.0.113.9/32"; valida la IP y el prefijo. Devuelve un mensaje si no sirve. */
export function normalizeNetwork(entry: string): { cidr?: string; error?: string } {
  const [ip = '', prefixText, extra] = entry.split('/');
  const family = isIP(ip);
  if (family !== 4 && family !== 6) return { error: `"${entry}" no es una IP válida` };
  if (extra !== undefined || (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText))) return { error: `"${entry}" no es un rango válido` };
  const max = family === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (prefix > max) return { error: `"${entry}": el prefijo pasa de /${max}` };
  if (prefix < MIN_PREFIX[family]) return { error: `"${entry}" es un rango demasiado amplio (mínimo /${MIN_PREFIX[family]}): el panel quedaría casi abierto` };
  return { cidr: `${ip.toLowerCase()}/${prefix}` };
}

/** Lee `panel:` de server.yml. Con errores, `access` no viene y los mensajes explican qué falta. */
export function panelAccess(server: ServerConfig): { access?: PanelAccess; issues: string[] } {
  const p = server.panel ?? {};
  const mode = p.access ?? 'tailscale';
  if (mode === 'tailscale') {
    const issues = p.domain || p.allow_ips ? ['panel.domain y panel.allow_ips solo se usan con panel.access: ip'] : [];
    return { access: { mode, networks: TAILSCALE_NETWORKS }, issues };
  }
  const issues: string[] = [];
  if (!p.domain) issues.push('con panel.access: ip falta panel.domain (el dominio del panel, con su certificado)');
  if (!p.allow_ips?.length) issues.push('con panel.access: ip falta panel.allow_ips (las IP desde las que se entra)');
  const networks: string[] = [];
  for (const entry of p.allow_ips ?? []) {
    const n = normalizeNetwork(entry);
    if (n.error) issues.push(`panel.allow_ips: ${n.error}`);
    else if (!networks.includes(n.cidr!)) networks.push(n.cidr!);
  }
  if (issues.length > 0) return { issues };
  return { access: { mode, domain: p.domain!, networks }, issues };
}
