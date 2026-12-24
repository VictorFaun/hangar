/**
 * P5 – Pruebas de seguridad del panel (guía, P5; plan 2.4 paso 9): acceso desde fuera de
 * Tailscale, un rol menor intentando acciones de admin, argumentos manipulados, CSRF y sesión
 * vencida. Todo debe fallar, no llegar a hangar y quedar en los eventos de acceso.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, hotp, PanelHangar, PanelStore, totpCounter, type HangarRunner, type PanelActor } from '@hangar/core';
import { buildPanelApp, networkFilter, PANEL_NETWORKS } from '../src/app';
import { DemoHangarRunner } from '../src/demo';

let dir: string;
let store: PanelStore;
let clock: Date;
const now = () => clock;
const advance = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const secrets: Record<string, string> = {};
const SESSION = '__Host-hangar_session';

class SpyRunner implements HangarRunner {
  calls: string[][] = [];
  private readonly demo = new DemoHangarRunner(now, { read: 0, action: 0 });
  json<T>(args: string[], actor: PanelActor, input?: string): Promise<T> {
    this.calls.push(args);
    return this.demo.json<T>(args, actor, input);
  }
  stream(args: string[], actor: PanelActor, onLine: (l: string) => void) {
    this.calls.push(args);
    return this.demo.stream(args, actor, onLine);
  }
}

type App = Awaited<ReturnType<typeof buildPanelApp>>;
interface Auth {
  session: string;
  csrf: string;
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'hangar-panel-sec-'));
  store = new PanelStore(path.join(dir, 'panel.db'));
  clock = new Date('2026-12-16T12:00:00Z');
  for (const [u, role] of [['ana', 'admin'], ['luis', 'lector'], ['pedro', 'operador']] as const) {
    secrets[u] = (await store.addUser(u, role, 'una clave larga', clock)).secret;
  }
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const runner = new SpyRunner();
  const app = await buildPanelApp({ store, hangar: new PanelHangar(runner), now });
  return { app, runner };
}

function cookieOf(res: { headers: Record<string, unknown> }, name: string): string | undefined {
  const raw = res.headers['set-cookie'];
  for (const c of (Array.isArray(raw) ? raw : raw ? [raw] : []) as string[]) {
    const m = new RegExp(`^${name.replace(/[-]/g, '\\-')}=([^;]*)`).exec(c);
    if (m && m[1]) return m[1];
  }
  return undefined;
}

const code = (user: string) => hotp(base32Decode(secrets[user]!), totpCounter(clock));

async function login(app: App, user = 'ana'): Promise<Auth> {
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: user, password: 'una clave larga' } });
  expect(r1.statusCode).toBe(200);
  advance(1);
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/totp', payload: { code: code(user) }, cookies: { '__Host-hangar_pending': cookieOf(r1, '__Host-hangar_pending')! } });
  expect(r2.statusCode).toBe(200);
  return { session: cookieOf(r2, SESSION)!, csrf: (r2.json() as { csrf: string }).csrf };
}

/** Cada petición sale de una IP de Tailscale distinta, para no tocar el tope de eventos por IP. */
let ipCounter = 0;
const tsIp = () => `100.64.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;

function call(app: App, auth: Auth | undefined, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  return app.inject({
    method: method as 'GET',
    url,
    remoteAddress: tsIp(),
    headers: { ...(auth && method !== 'GET' ? { 'x-csrf-token': auth.csrf } : {}), ...headers },
    ...(auth ? { cookies: { [SESSION]: auth.session } } : {}),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

/** Comandos de hangar que cambian algo (las lecturas pueden ocurrir para validar contra el registro). */
const READ_COMMANDS = new Set(['status', 'show', 'releases', 'deploys', 'system', 'audit', 'backup', 'migrate', 'vars', 'edit', 'logs']);
function mutating(calls: string[][]): string[][] {
  return calls.filter((c) => {
    const [cmd, sub] = c;
    if (cmd === 'backup') return sub !== 'list';
    if (cmd === 'migrate') return sub !== 'status';
    if (cmd === 'vars') return sub !== 'list';
    if (cmd === 'edit') return !c.includes('--print') && !c.includes('--preview');
    if (cmd === 'new') return !c.includes('--preview');
    if (cmd === 'env') return !c.includes('--dry-run');
    return !READ_COMMANDS.has(cmd!);
  });
}

/** Todas las rutas que cambian algo, con el rol mínimo que las permite. */
const ACTIONS: { role: 'operador' | 'admin'; method: string; url: string; body?: unknown }[] = [
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/qa/restart' },
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/dev/pause' },
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/dev/resume' },
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/qa/migrate' },
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/qa/rollback', body: {} },
  { role: 'operador', method: 'POST', url: '/api/apps/clinica/qa/api/restart' },
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/dev/db/reset' },
  { role: 'operador', method: 'POST', url: '/api/backups/api-tienda/qa/run' },
  { role: 'operador', method: 'POST', url: '/api/apps/api-tienda/promote', body: { from: 'qa', to: 'demo' } },
  { role: 'admin', method: 'PUT', url: '/api/apps/api-tienda/qa/vars/API_KEY', body: { value: 'x' } },
  { role: 'admin', method: 'DELETE', url: '/api/apps/api-tienda/qa/vars/API_KEY' },
  { role: 'admin', method: 'POST', url: '/api/apps/api-tienda/qa/db/restore', body: { snapshot: 'manual-2026.sql.gz' } },
  { role: 'admin', method: 'POST', url: '/api/update/search' },
  { role: 'admin', method: 'DELETE', url: '/api/backups/api-tienda/qa', body: { kind: 'snapshot', file: 'manual-2026.sql.gz' } },
  { role: 'admin', method: 'DELETE', url: '/api/apps/api-tienda/qa/releases/20261216-120000-abc1234', body: {} },
  { role: 'admin', method: 'POST', url: '/api/apps/api-tienda/db/clone', body: { from: 'prod', to: 'qa' } },
  { role: 'admin', method: 'POST', url: '/api/apps/preview', body: { name: 'nueva', type: 'static', repo: 'org/nueva', envs: [{ name: 'prod', domain: 'nueva.cl' }] } },
  { role: 'admin', method: 'POST', url: '/api/apps', body: { name: 'nueva', type: 'static', repo: 'org/nueva', envs: [{ name: 'prod', domain: 'nueva.cl' }] } },
  { role: 'admin', method: 'POST', url: '/api/registry/landing/preview', body: { text: 'name: landing\n' } },
  { role: 'admin', method: 'PATCH', url: '/api/apps/landing', body: { text: 'name: landing\n' } },
  { role: 'admin', method: 'POST', url: '/api/apps/landing/apply', body: {} },
  { role: 'admin', method: 'POST', url: '/api/apps/landing/environments', body: { name: 'qa', domains: ['qa.thedifference.cl'] } },
  { role: 'admin', method: 'DELETE', url: '/api/apps/web-tienda/qa', body: { confirm: 'web-tienda' } },
  { role: 'admin', method: 'DELETE', url: '/api/apps/landing', body: { confirm: 'landing' } },
];
const ADMIN_READS = ['/api/apps/api-tienda/qa/vars', '/api/registry/landing', '/api/access'];

describe('P5: acceso desde fuera de Tailscale', () => {
  it('el filtro de red acepta Tailscale y loopback, y nada más', () => {
    const ok = networkFilter(PANEL_NETWORKS);
    for (const ip of ['100.64.0.1', '100.127.255.254', '127.0.0.1', '::1', '::ffff:127.0.0.1', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ab12::99']) expect(ok(ip), ip).toBe(true);
    for (const ip of ['100.63.255.255', '100.128.0.1', '203.0.113.9', '10.0.0.1', '192.168.1.10', '::ffff:203.0.113.9', '2001:db8::1', 'fd7a:115c:a1e1::1', '', 'localhost', '100.64.0.1, 1.2.3.4']) {
      expect(ok(ip), ip).toBe(false);
    }
  });

  it('una IP pública detrás de Nginx no llega ni al login, y queda registrada', async () => {
    const { app, runner } = await setup();
    const auth = await login(app);
    for (const [method, url, ip] of [
      ['POST', '/api/auth/login', '203.0.113.9'],
      ['GET', '/api/apps', '198.51.100.20'],
      ['POST', '/api/apps/api-tienda/qa/restart', '2001:db8::7'],
      ['GET', '/api/apps/api-tienda/qa/vars', '192.168.1.10'],
    ] as const) {
      const before = runner.calls.length;
      const r = await app.inject({
        method,
        url,
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': ip, 'x-csrf-token': auth.csrf },
        cookies: { [SESSION]: auth.session },
        ...(method === 'POST' ? { payload: url.includes('login') ? { username: 'ana', password: 'una clave larga' } : {} } : {}),
      });
      expect(r.statusCode, `${method} ${url}`).toBe(403);
      expect(r.json()).toEqual({ error: 'el panel solo responde por Tailscale' });
      expect(runner.calls.length).toBe(before);
      expect(store.events(1)[0]).toMatchObject({ event: 'fuera-de-red', ip, username: 'anonimo' });
    }
    // Ni una sesión válida ni las credenciales correctas sirven: no hubo login ni intentos fallidos.
    expect(store.events().filter((e) => e.event === 'login')).toHaveLength(1);
    expect(store.events().some((e) => e.event === 'login-fallido')).toBe(false);
  });

  it('en modo ip solo entran las IP permitidas: Tailscale ya no sirve (D-098)', async () => {
    const app = await buildPanelApp({ store, hangar: new PanelHangar(new SpyRunner()), now, access: 'ip', networks: ['203.0.113.9/32', '198.51.100.0/24', '127.0.0.0/8', '::1/128'] });
    const call = (ip: string) => app.inject({ method: 'GET', url: '/api/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': ip } });
    for (const ip of ['203.0.113.9', '198.51.100.77']) expect((await call(ip)).statusCode, ip).toBe(401);
    for (const ip of ['203.0.113.10', '100.64.0.1', '198.51.101.1']) {
      const r = await call(ip);
      expect(r.statusCode, ip).toBe(403);
      expect(r.json()).toEqual({ error: 'el panel no responde desde esta IP' });
    }
  });

  it('una conexión directa que no viene de Nginx tampoco, ni falsificando X-Forwarded-For', async () => {
    const { app } = await setup();
    const direct = await app.inject({ url: '/api/auth/me', remoteAddress: '203.0.113.5', headers: { 'x-forwarded-for': '100.64.0.9' } });
    expect(direct.statusCode).toBe(403);
    expect(store.events(1)[0]).toMatchObject({ event: 'fuera-de-red', ip: '203.0.113.5' });
    // Desde Tailscale, una cabecera inventada no cambia la IP registrada (solo se confía en 127.0.0.1).
    const spoof = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '100.70.1.2', headers: { 'x-forwarded-for': '127.0.0.1' }, payload: { username: 'ana', password: 'mala' } });
    expect(spoof.statusCode).toBe(401);
    expect(store.events(1)[0]).toMatchObject({ event: 'login-fallido', ip: '100.70.1.2' });
    // Por IPv6 de Tailscale sí se llega.
    expect((await app.inject({ url: '/api/auth/me', remoteAddress: 'fd7a:115c:a1e0::5' })).statusCode).toBe(401);
  });

  it('el panel no arranca escuchando fuera de loopback', async () => {
    const { readFile } = await import('node:fs/promises');
    const main = await readFile(path.join(__dirname, '../src/main.ts'), 'utf8');
    expect(main).toMatch(/host !== '127\.0\.0\.1' && host !== '::1' && host !== 'localhost'/);
    const nginx = await readFile(path.join(__dirname, '../../../templates/panel/nginx.conf'), 'utf8');
    expect(nginx).toMatch(/listen \{\{TS_IP\}\}:443/);
    expect(nginx).not.toMatch(/listen (80|443|\[::\])/);
    expect(nginx).toMatch(/allow 100\.64\.0\.0\/10;\s+allow fd7a:115c:a1e0::\/48;\s+deny all;/);
    expect(nginx).toMatch(/proxy_set_header X-Forwarded-For \$remote_addr;/);
  });
});

describe('P5: rol menor intentando acciones de otro nivel', () => {
  it('el lector no puede ninguna acción ni lectura de admin', async () => {
    const { app, runner } = await setup();
    const lector = await login(app, 'luis');
    const before = store.events().length;
    for (const a of ACTIONS) {
      const r = await call(app, lector, a.method, a.url, a.body);
      expect(r.statusCode, `${a.method} ${a.url}`).toBe(403);
      expect(r.json().error).toMatch(/necesitas el rol/);
    }
    for (const url of ADMIN_READS) expect((await call(app, lector, 'GET', url)).statusCode, url).toBe(403);
    expect(runner.calls).toEqual([]);
    const denied = store.events().slice(0, store.events().length - before);
    expect(denied).toHaveLength(ACTIONS.length + ADMIN_READS.length);
    expect(denied.every((e) => e.event === 'rechazado' && e.username === 'luis' && /^403 /.test(e.detail ?? ''))).toBe(true);
    expect(denied.map((e) => e.detail)).toContain('403 DELETE /api/apps/landing: necesitas el rol admin');
  });

  it('el operador no puede las acciones de admin, aunque haya confirmado con TOTP', async () => {
    const { app, runner } = await setup();
    const op = await login(app, 'pedro');
    advance(1);
    expect((await call(app, op, 'POST', '/api/auth/reauth', { code: code('pedro') })).statusCode).toBe(200);
    for (const a of ACTIONS.filter((x) => x.role === 'admin')) {
      expect((await call(app, op, a.method, a.url, a.body)).statusCode, `${a.method} ${a.url}`).toBe(403);
    }
    for (const url of ADMIN_READS) expect((await call(app, op, 'GET', url)).statusCode, url).toBe(403);
    expect(runner.calls).toEqual([]);
    expect(store.events().filter((e) => e.event === 'rechazado' && e.username === 'pedro')).toHaveLength(ACTIONS.filter((x) => x.role === 'admin').length + ADMIN_READS.length);
  });

  it('quitar un usuario corta su sesión abierta', async () => {
    const { app } = await setup();
    const auth = await login(app, 'pedro');
    expect((await call(app, auth, 'POST', '/api/apps/api-tienda/qa/restart')).statusCode).toBe(200);
    store.removeUser('pedro');
    expect((await call(app, auth, 'POST', '/api/apps/api-tienda/qa/restart')).statusCode).toBe(401);
  });
});

describe('P5: argumentos manipulados', () => {
  // ".." y "%2e%2e" los resuelve el cliente (y Nginx) antes de llegar; "%2F" no.
  const EVIL = [
    '..%2F..%2Fetc',
    '..%2F',
    'API-TIENDA',
    'api_tienda',
    'a;id',
    'a%24(id)',
    'a%60id%60',
    'a%20b',
    'a%00b',
    'a%0Ab',
    '%C3%B1and%C3%BA',
    '-rf',
    '--json',
    '--yes',
    'a'.repeat(300),
    'prod%40qa',
    'x%2Fy',
  ];

  it('nombres de app, entorno y componente inválidos no llegan a hangar', async () => {
    const { app, runner } = await setup();
    const admin = await login(app);
    advance(1);
    expect((await call(app, admin, 'POST', '/api/auth/reauth', { code: code('ana') })).statusCode).toBe(200);
    const urls = EVIL.flatMap((e) => [
      ['GET', `/api/apps/${e}`],
      ['GET', `/api/apps/${e}/prod`],
      ['GET', `/api/apps/api-tienda/${e}`],
      ['GET', `/api/apps/clinica/qa/${e}`],
      ['GET', `/api/apps/api-tienda/${e}/releases`],
      ['GET', `/api/apps/api-tienda/${e}/vars`],
      ['GET', `/api/registry/${e}`],
      ['POST', `/api/apps/${e}/qa/restart`],
      ['POST', `/api/apps/api-tienda/${e}/restart`],
      ['POST', `/api/apps/clinica/qa/${e}/restart`],
      ['POST', `/api/backups/${e}/qa/run`],
      // Como clave de variable, solo lo que no es un nombre de variable válido.
      ...(/^[A-Za-z_][A-Za-z0-9_]*$/.test(e) ? [] : [['PUT', `/api/apps/api-tienda/qa/vars/${e}`]]),
      ['DELETE', `/api/apps/${e}/qa`],
      ['DELETE', `/api/apps/${e}`],
    ]);
    const before = runner.calls.length;
    for (const [method, url] of urls) {
      const body = method === 'PUT' ? { value: 'x' } : method === 'DELETE' ? { confirm: 'x' } : method === 'POST' ? {} : undefined;
      const r = await call(app, admin, method!, url!, body);
      expect([400, 404], `${method} ${url} → ${r.statusCode} ${r.body}`).toContain(r.statusCode);
    }
    // Ninguna llamada a hangar con un argumento que no pase las expresiones de la especificación.
    const SAFE = /^(--?[a-z-]+|[a-z][a-z0-9-]*(\/[a-z][a-z0-9]*)?(@[a-z][a-z0-9-]*)?|[A-Z][A-Z0-9_]*)$/;
    for (const c of runner.calls.slice(before)) for (const arg of c) expect(arg, c.join(' ')).toMatch(SAFE);
    expect(mutating(runner.calls.slice(before))).toEqual([]);
    // Cada intento quedó registrado.
    expect(store.events(1000).filter((e) => e.event === 'rechazado' && e.username === 'ana').length).toBe(urls.length);
  });

  it('nombres válidos que no existen dan 404 y quedan registrados', async () => {
    const { app } = await setup();
    const admin = await login(app);
    for (const url of ['/api/apps/noexiste', '/api/apps/noexiste/prod', '/api/apps/api-tienda/staging', '/api/registry/noexiste']) {
      const r = await call(app, admin, 'GET', url);
      expect(r.statusCode, url).toBe(404);
    }
    expect((await call(app, admin, 'POST', '/api/apps/noexiste/prod/restart')).statusCode).toBe(404);
    expect((await call(app, admin, 'GET', '/api/no/existe/esta/ruta/para/nada')).statusCode).toBe(404);
    expect(store.events().filter((e) => e.event === 'rechazado' && /^404 /.test(e.detail ?? ''))).toHaveLength(6);
  });

  it('cuerpos manipulados: releases, respaldos, claves, valores y campos de más', async () => {
    const { app, runner } = await setup();
    const admin = await login(app);
    advance(1);
    expect((await call(app, admin, 'POST', '/api/auth/reauth', { code: code('ana') })).statusCode).toBe(200);
    const before = runner.calls.length;
    const bad: [string, string, unknown][] = [
      ['POST', '/api/apps/api-tienda/qa/rollback', { release: '../../etc/passwd' }],
      ['POST', '/api/apps/api-tienda/qa/rollback', { release: '20261216-1200-abc1234; rm -rf /' }],
      ['POST', '/api/apps/api-tienda/qa/rollback', { release: '--yes' }],
      ['POST', '/api/apps/api-tienda/qa/rollback', { release: 'x', extra: true }],
      ['POST', '/api/apps/api-tienda/promote', { from: '../prod', to: 'qa' }],
      ['POST', '/api/apps/api-tienda/promote', { from: 'qa', to: 'demo', force: true }],
      ['POST', '/api/apps/api-tienda/qa/db/restore', { snapshot: '../../../etc/shadow.sql.gz' }],
      ['POST', '/api/apps/api-tienda/qa/db/restore', { snapshot: '/var/backups/x.sql.gz' }],
      ['POST', '/api/apps/api-tienda/qa/db/restore', { snapshot: 'x.sql' }],
      ['DELETE', '/api/backups/api-tienda/qa', { kind: 'daily', file: '../../../etc/shadow' }],
      ['DELETE', '/api/backups/api-tienda/qa', { kind: 'daily', file: '--yes' }],
      ['DELETE', '/api/backups/api-tienda/qa', { kind: '../prod/daily', file: '20261216.sql.gz' }],
      ['DELETE', '/api/backups/api-tienda/qa', { kind: 'daily', file: '20261216.sql.gz', force: true }],
      ['DELETE', '/api/apps/api-tienda/qa/releases/..%2F..%2Fprod', {}],
      ['DELETE', '/api/apps/api-tienda/qa/releases/--yes', {}],
      ['POST', '/api/apps/api-tienda/db/clone', { from: 'prod', to: 'qa', noSanitize: true }],
      ['POST', '/api/apps/api-tienda/db/clone', { from: 'prod', to: 'qa;id' }],
      ['PUT', '/api/apps/api-tienda/qa/vars/API_KEY', { value: 'a\nOTRA=1' }],
      ['PUT', '/api/apps/api-tienda/qa/vars/API_KEY', { value: 'a\u0000b' }],
      ['PUT', '/api/apps/api-tienda/qa/vars/API_KEY', { value: 'x'.repeat(5000) }],
      ['PUT', '/api/apps/api-tienda/qa/vars/API_KEY', { value: 1 }],
      ['PUT', '/api/apps/api-tienda/qa/vars/1KEY', { value: 'x' }],
      ['POST', '/api/apps', { name: 'nueva', type: 'static', repo: 'org/nueva --yes', envs: [{ name: 'prod', domain: 'nueva.cl' }] }],
      ['POST', '/api/apps', { name: 'nueva', type: 'static', repo: 'org/nueva', envs: [{ name: 'prod', domain: 'nueva.cl;id' }] }],
      ['POST', '/api/apps', { name: 'nueva', type: 'static', repo: 'org/nueva', envs: [{ name: 'prod', domain: 'nueva.cl' }], migrationsCommand: 'npm run x && curl evil' }],
      ['POST', '/api/apps', { name: 'nueva', type: 'static', repo: 'org/nueva', envs: [{ name: 'prod', domain: 'nueva.cl' }], migrationsCommand: '--help' }],
      ['POST', '/api/apps', { name: 'nueva', type: 'php', repo: 'org/nueva', envs: [{ name: 'prod', domain: 'nueva.cl' }] }],
      ['POST', '/api/apps/landing/environments', { name: 'qa', branch: '-x' }],
      ['POST', '/api/apps/landing/environments', { name: 'qa', domains: ['../x'] }],
      ['DELETE', '/api/apps/landing', { confirm: 'otra' }],
      ['DELETE', '/api/apps/landing', {}],
      ['PATCH', '/api/apps/landing', { text: 1 }],
    ];
    for (const [method, url, body] of bad) {
      const r = await call(app, admin, method, url, body);
      expect(r.statusCode, `${method} ${url} ${JSON.stringify(body).slice(0, 80)} → ${r.body}`).toBe(400);
    }
    expect(mutating(runner.calls.slice(before))).toEqual([]);
    // Un registro de más de 256 KB ni se lee.
    const big = await call(app, admin, 'PATCH', '/api/apps/landing', { text: 'a'.repeat(300 * 1024) });
    expect(big.statusCode).toBe(413);
    // El tipo de contenido debe ser JSON.
    const form = await app.inject({ method: 'POST', url: '/api/apps/api-tienda/qa/restart', remoteAddress: tsIp(), headers: { 'x-csrf-token': admin.csrf, 'content-type': 'text/plain' }, cookies: { [SESSION]: admin.session }, payload: 'x' });
    expect(form.statusCode).toBe(415);
    expect(mutating(runner.calls.slice(before))).toEqual([]);
    expect(store.events().filter((e) => e.event === 'rechazado').length).toBe(bad.length + 2);
  });

  it('los filtros de la auditoría y los logs validan sus parámetros', async () => {
    const { app, runner } = await setup();
    const admin = await login(app);
    for (const q of ['app=../x', 'user=a%3Bb', 'origin=shell', 'command=--all']) {
      const r = await call(app, admin, 'GET', `/api/audit?${q}`);
      expect(r.statusCode, q).toBe(400);
    }
    expect(runner.calls).toEqual([]);
    // Los logs acotan las líneas y solo aceptan los filtros conocidos.
    const hangar = new PanelHangar(runner);
    const who = { username: 'ana', ip: '100.64.0.1' };
    hangar.logs(who, { app: 'api-tienda', env: 'qa' }, 1e9, () => undefined).stop();
    expect(runner.calls.at(-1)).toEqual(['logs', 'api-tienda@qa', '--lines', '2000', '--follow']);
    expect(() => hangar.logs(who, { app: 'api-tienda', env: 'qa;id' }, 10, () => undefined)).toThrow(/inválido/);
  });
});

describe('P5: CSRF y sesión vencida', () => {
  it('sin token, con un token ajeno o desde otro sitio: rechazado y registrado', async () => {
    const { app, runner } = await setup();
    const ana = await login(app, 'ana');
    const pedro = await login(app, 'pedro');
    const url = '/api/apps/api-tienda/qa/restart';
    const cases: [string, Record<string, string>, Auth][] = [
      ['sin token', {}, { ...ana, csrf: '' }],
      ['token vacío', { 'x-csrf-token': '' }, ana],
      ['token de otra sesión', { 'x-csrf-token': pedro.csrf }, ana],
      ['token alterado', { 'x-csrf-token': ana.csrf.slice(0, -2) + 'xx' }, ana],
      ['otro sitio', { 'x-csrf-token': ana.csrf, 'sec-fetch-site': 'cross-site' }, ana],
      ['mismo sitio, otro origen', { 'x-csrf-token': ana.csrf, 'sec-fetch-site': 'same-site' }, ana],
    ];
    for (const [label, headers, auth] of cases) {
      const r = await app.inject({ method: 'POST', url, remoteAddress: tsIp(), headers, cookies: { [SESSION]: auth.session } });
      expect(r.statusCode, label).toBe(403);
    }
    // Un DELETE y un PUT sin token tampoco pasan.
    for (const [method, u] of [['DELETE', '/api/apps/landing'], ['PUT', '/api/apps/api-tienda/qa/vars/API_KEY']] as const) {
      const r = await app.inject({ method, url: u, remoteAddress: tsIp(), cookies: { [SESSION]: ana.session }, payload: {} });
      expect(r.statusCode, `${method} ${u}`).toBe(403);
    }
    expect(mutating(runner.calls)).toEqual([]);
    const denied = store.events().filter((e) => e.event === 'rechazado');
    expect(denied).toHaveLength(cases.length + 2);
    expect(denied.filter((e) => /CSRF/.test(e.detail ?? ''))).toHaveLength(cases.length);
    expect(denied.filter((e) => /otro sitio/.test(e.detail ?? ''))).toHaveLength(2);
    // Con el token correcto, la misma petición pasa.
    expect((await call(app, ana, 'POST', url)).statusCode).toBe(200);
  });

  it('la sesión vence por inactividad y a las 8 horas, y el intento queda registrado', async () => {
    const { app, runner } = await setup();
    const idle = await login(app, 'pedro');
    advance(31);
    const r = await call(app, idle, 'POST', '/api/apps/api-tienda/qa/restart');
    expect(r.statusCode).toBe(401);
    expect(store.events(1)[0]).toMatchObject({ event: 'sesion-vencida', username: 'anonimo' });
    // La cookie vieja no revive: la sesión se borró.
    advance(-31);
    expect((await call(app, idle, 'GET', '/api/auth/me')).statusCode).toBe(401);
    advance(31);

    const active = await login(app, 'pedro');
    for (let m = 0; m < 8 * 60 - 25; m += 25) {
      advance(25);
      expect((await call(app, active, 'GET', '/api/auth/me')).statusCode, `minuto ${m}`).toBe(200);
    }
    advance(30);
    expect((await call(app, active, 'GET', '/api/apps')).statusCode).toBe(401);
    expect(store.events(1)[0]).toMatchObject({ event: 'sesion-vencida' });
    expect(mutating(runner.calls)).toEqual([]);
  });

  it('una cookie inventada o la de una sesión cerrada no sirven', async () => {
    const { app } = await setup();
    const auth = await login(app);
    expect((await call(app, { session: 'x'.repeat(43), csrf: auth.csrf }, 'GET', '/api/apps')).statusCode).toBe(401);
    expect((await call(app, auth, 'POST', '/api/auth/logout')).statusCode).toBe(200);
    expect((await call(app, auth, 'GET', '/api/apps')).statusCode).toBe(401);
    expect((await call(app, auth, 'POST', '/api/apps/api-tienda/qa/restart')).statusCode).toBe(401);
    expect(store.events().filter((e) => e.event === 'sesion-vencida')).toHaveLength(3);
    // Sin cookie, /me es la app viendo si hay sesión: no se registra; otra ruta sí.
    expect((await call(app, undefined, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await call(app, undefined, 'GET', '/api/apps')).statusCode).toBe(401);
    expect(store.events().filter((e) => e.event === 'sin-sesion')).toHaveLength(1);
  });

  it('el código TOTP del login no sirve para confirmar, y un código malo queda registrado', async () => {
    const { app } = await setup();
    const auth = await login(app);
    // Mismo intervalo de 30 segundos que el login: el código ya se usó.
    expect((await call(app, auth, 'POST', '/api/auth/reauth', { code: code('ana') })).statusCode).toBe(401);
    expect((await call(app, auth, 'POST', '/api/auth/reauth', { code: '000000' })).statusCode).toBe(401);
    expect(store.events().filter((e) => e.event === 'reauth-fallida')).toHaveLength(2);
    // Sin confirmar, una acción sensible pide el código y no llega a hangar.
    const r = await call(app, auth, 'PUT', '/api/apps/api-tienda/qa/vars/API_KEY', { value: 'x' });
    expect(r.statusCode).toBe(428);
  });

  it('el registro de rechazos tiene un tope por IP y minuto', async () => {
    const { app } = await setup();
    for (let i = 0; i < 50; i++) await app.inject({ url: '/api/apps', remoteAddress: '100.64.9.9' });
    expect(store.events().filter((e) => e.ip === '100.64.9.9')).toHaveLength(30);
    advance(1);
    await app.inject({ url: '/api/apps', remoteAddress: '100.64.9.9' });
    expect(store.events().filter((e) => e.ip === '100.64.9.9')).toHaveLength(31);
  });
});
