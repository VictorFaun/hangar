/** Verifica que los dominios apuntan a este servidor antes de pedir certificados (plan 1.3, paso 2). */
import type { ServerConfig } from './config/types';
import type { Sys } from './sys';

export interface DnsCheck {
  domain: string;
  ok: boolean;
  addresses: string[];
}

/** IPs del servidor: `server.public_ip` o, si no está, las de sus interfaces. */
export function serverAddresses(sys: Sys, server: ServerConfig): string[] {
  const configured = server.server.public_ip;
  if (configured) return Array.isArray(configured) ? configured : [configured];
  return sys.net.localAddresses();
}

export async function checkDomains(sys: Sys, server: ServerConfig, domains: string[]): Promise<DnsCheck[]> {
  const mine = new Set(serverAddresses(sys, server));
  const out: DnsCheck[] = [];
  for (const domain of domains) {
    const addresses = await sys.net.resolveHost(domain);
    out.push({ domain, addresses, ok: addresses.some((a) => mine.has(a)) });
  }
  return out;
}

export function dnsCheckEnabled(server: ServerConfig): boolean {
  return server.dns?.check !== false;
}

export function dnsAdvice(server: ServerConfig, sys: Sys, failed: DnsCheck[]): string {
  const ip = serverAddresses(sys, server)[0] ?? '<ip-del-servidor>';
  return failed
    .map((f) => `  ${f.domain} → ${f.addresses.length ? f.addresses.join(', ') : 'sin registros'} (agrega un registro A hacia ${ip})`)
    .join('\n');
}
