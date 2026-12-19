/**
 * Arranque de panel-api. En el servidor lo levanta systemd como el usuario `panel`, escuchando
 * solo en 127.0.0.1 (Nginx lo publica en la IP de Tailscale).
 *
 * Variables: HANGAR_PANEL_LISTEN (127.0.0.1:3900), HANGAR_PANEL_DB (/var/lib/hangar/panel/panel.db),
 * HANGAR_BIN (/opt/hangar/current/bin/hangar), HANGAR_PANEL_ACCESS (tailscale o ip) y
 * HANGAR_PANEL_NETWORKS (redes permitidas separadas por comas; las escribe el módulo panel).
 * Solo desarrollo: HANGAR_PANEL_DEMO=1 (datos de ejemplo, usuario demo y cookies sin Secure)
 * y HANGAR_PANEL_WEB=<carpeta de panel-web compilado>.
 */
import { userInfo } from 'node:os';
import path from 'node:path';
import { hotp, base32Decode, LOOPBACK_NETWORKS, normalizeNetwork, PANEL_SYSTEM_USER, PanelHangar, PanelStore, SERVER_PATHS, SudoHangarRunner, TAILSCALE_NETWORKS, totpCounter } from '@hangar/core';
import { buildPanelApp } from './app';
import { DemoHangarRunner } from './demo';

const env = process.env;
const demo = env.HANGAR_PANEL_DEMO === '1';
const [host, portText] = (env.HANGAR_PANEL_LISTEN ?? '127.0.0.1:3900').split(':');
const port = Number(portText);

if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
  // El panel nunca escucha en una IP pública: Nginx lo publica solo en la IP de Tailscale.
  console.error(`HANGAR_PANEL_LISTEN debe ser 127.0.0.1:<puerto>, no ${host}`);
  process.exit(2);
}
if (demo && userInfo().username === PANEL_SYSTEM_USER) {
  console.error(`El modo demo no se permite en un servidor (usuario ${PANEL_SYSTEM_USER}).`);
  process.exit(2);
}

// Por dónde se entra (D-098). Un valor inválido detiene el arranque: nunca se abre de más.
const access = env.HANGAR_PANEL_ACCESS || 'tailscale';
if (access !== 'tailscale' && access !== 'ip') {
  console.error(`HANGAR_PANEL_ACCESS debe ser tailscale o ip, no ${access}`);
  process.exit(2);
}
// En modo tailscale las redes son siempre las de Tailscale; en modo ip, las de server.yml.
const networks: string[] = access === 'tailscale' ? [...TAILSCALE_NETWORKS] : [];
for (const entry of access === 'ip' ? (env.HANGAR_PANEL_NETWORKS ?? '').split(',').filter(Boolean) : []) {
  const n = normalizeNetwork(entry);
  if (!n.cidr) {
    console.error(`HANGAR_PANEL_NETWORKS: ${n.error}`);
    process.exit(2);
  }
  networks.push(n.cidr);
}
if (networks.length === 0) {
  console.error('HANGAR_PANEL_NETWORKS está vacío: en modo ip hacen falta las IP permitidas');
  process.exit(2);
}

const dbFile = env.HANGAR_PANEL_DB ?? (demo ? path.resolve('panel-demo.db') : SERVER_PATHS.panelDb);
const store = new PanelStore(dbFile);

if (demo && !store.listUsers().some((u) => u.username === 'demo')) {
  const t = await store.addUser('demo', 'admin', 'demo-demo-demo', new Date());
  console.log(`Usuario de demo: demo / demo-demo-demo — secreto TOTP ${t.secret}`);
  console.log(`Código TOTP de ahora: ${hotp(base32Decode(t.secret), totpCounter(new Date()))}`);
}

const hangar = new PanelHangar(demo ? new DemoHangarRunner() : new SudoHangarRunner(env.HANGAR_BIN ?? '/opt/hangar/current/bin/hangar'));
const app = await buildPanelApp({
  store,
  hangar,
  secureCookies: !demo,
  access,
  networks: [...networks, ...LOOPBACK_NETWORKS],
  ...(env.HANGAR_PANEL_WEB ? { webDir: env.HANGAR_PANEL_WEB } : {}),
  logger: !demo,
});

setInterval(() => store.prune(new Date()), 10 * 60_000).unref();
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    void app.close().then(() => {
      store.close();
      process.exit(0);
    });
  });
}

await app.listen({ host, port });
console.log(`panel-api escuchando en http://${host}:${port}${demo ? ' (modo demo)' : ''}`);
