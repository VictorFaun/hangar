import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, hotp, PanelHangar, PanelStore, totpCounter, type HangarRunner, type PanelActor } from '@hangar/core';
import { buildPanelApp, groupStatus } from '../src/app';
import { DemoHangarRunner } from '../src/demo';

let dir: string;
let store: PanelStore;
let clock: Date;
const now = () => clock;
const advance = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const secrets: Record<string, string> = {};

/** Runner que registra las llamadas y responde con el demo. */
class SpyRunner implements HangarRunner {
  calls: { args: string[]; actor: PanelActor; input?: string }[] = [];
  private readonly demo = new DemoHangarRunner(now, { read: 0, action: 0 });
  json<T>(args: string[], actor: PanelActor, input?: string): Promise<T> {
    this.calls.push({ args, actor, ...(input !== undefined ? { input } : {}) });
    return this.demo.json<T>(args, actor, input);
  }
  stream(args: string[], actor: PanelActor, onLine: (l: string) => void) {
    this.calls.push({ args, actor });
    return this.demo.stream(args, actor, onLine);
  }
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'hangar-panel-'));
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
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of list as string[]) {
    const m = new RegExp(`^${name.replace(/[-]/g, '\\-')}=([^;]*)`).exec(c);
    if (m && m[1]) return m[1];
  }
  return undefined;
}

async function login(app: Awaited<ReturnType<typeof setup>>['app'], user = 'ana') {
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: user, password: 'una clave larga' } });
  expect(r1.statusCode).toBe(200);
  const pending = cookieOf(r1, '__Host-hangar_pending')!;
  advance(1);
  const code = hotp(base32Decode(secrets[user]!), totpCounter(clock));
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/totp', payload: { code }, cookies: { '__Host-hangar_pending': pending } });
  expect(r2.statusCode).toBe(200);
  const session = cookieOf(r2, '__Host-hangar_session')!;
  return { session, csrf: (r2.json() as { csrf: string }).csrf, raw: r2 };
}

describe('panel-api', () => {
  it('login en dos pasos con cookies HttpOnly, Secure y SameSite=Strict', async () => {
    const { app } = await setup();
    const { session, raw } = await login(app);
    expect(String(raw.headers['set-cookie'])).toMatch(/HttpOnly/);
    expect(String(raw.headers['set-cookie'])).toMatch(/Secure/);
    expect(String(raw.headers['set-cookie'])).toMatch(/SameSite=Strict/);
    expect(raw.json()).toMatchObject({ username: 'ana', role: 'admin' });
    const me = await app.inject({ url: '/api/auth/me', cookies: { '__Host-hangar_session': session } });
    expect(me.json()).toMatchObject({ username: 'ana', role: 'admin' });
    expect(me.headers['cache-control']).toBe('no-store');
    expect(me.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
  });

  it('rechaza sin sesión, con contraseña mala y con código TOTP malo', async () => {
    const { app } = await setup();
    expect((await app.inject({ url: '/api/apps' })).statusCode).toBe(401);
    const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'otra clave larga' } });
    expect(bad.statusCode).toBe(401);
    const nouser = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'nadie', password: 'otra clave larga' } });
    expect(nouser.json()).toEqual(bad.json()); // mismo mensaje: no revela si el usuario existe
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'una clave larga' } });
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/totp', payload: { code: '000000' }, cookies: { '__Host-hangar_pending': cookieOf(r1, '__Host-hangar_pending')! } });
    expect(r2.statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/totp', payload: { code: '000000' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana' } })).statusCode).toBe(400);
  });

  it('limita los intentos de login por IP', async () => {
    const { app } = await setup();
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: `u${i}x`, password: 'otra clave larga' } })).statusCode;
    }
    expect(last).toBe(429);
  });

  it('exige CSRF y mismo origen en las peticiones que cambian algo', async () => {
    const { app } = await setup();
    const { session, csrf } = await login(app);
    const cookies = { '__Host-hangar_session': session };
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', cookies })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', cookies, headers: { 'x-csrf-token': 'x' } })).statusCode).toBe(403);
    const cross = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies, headers: { 'x-csrf-token': csrf, 'sec-fetch-site': 'cross-site' } });
    expect(cross.statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies, headers: { 'x-csrf-token': csrf, 'sec-fetch-site': 'same-origin' } });
    expect(ok.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
  });

  it('la sesión vence tras 30 minutos sin uso', async () => {
    const { app } = await setup();
    const { session } = await login(app);
    advance(31);
    expect((await app.inject({ url: '/api/apps', cookies: { '__Host-hangar_session': session } })).statusCode).toBe(401);
  });

  it('las lecturas llaman a hangar con el actor y la IP, y agrupan por app', async () => {
    const { app, runner } = await setup();
    const { session } = await login(app);
    const cookies = { '__Host-hangar_session': session };
    const apps = (await app.inject({ url: '/api/apps', cookies })).json() as { name: string; project: boolean; envs: { env: string }[] }[];
    expect(apps.map((a) => a.name)).toEqual(['api-tienda', 'clinica', 'landing', 'web-tienda']);
    expect(apps.find((a) => a.name === 'clinica')!.project).toBe(true);
    expect(apps[0]!.envs.map((e) => e.env)).toEqual(['prod', 'qa', 'demo', 'dev']);
    expect(runner.calls[0]).toEqual({ args: ['status'], actor: { username: 'ana', ip: '127.0.0.1' } });

    const detail = (await app.inject({ url: '/api/apps/clinica/qa/api', cookies })).json() as { ref: string; releases: unknown[] };
    expect(detail.ref).toBe('clinica/api@qa');
    expect(runner.calls.some((c) => c.args.join(' ') === 'releases clinica/api@qa')).toBe(true);

    expect((await app.inject({ url: '/api/system', cookies })).json()).toMatchObject({ hostname: 'hostinger1' });
    expect((await app.inject({ url: '/api/backups?app=api-tienda', cookies })).statusCode).toBe(200);
    await app.inject({ url: '/api/audit?origin=panel&limit=50', cookies });
    expect(runner.calls.at(-1)!.args).toEqual(['audit', '--limit', '50', '--origin', 'panel']);
  });

  it('valida los parámetros antes de llamar a hangar', async () => {
    const { app, runner } = await setup();
    const { session } = await login(app);
    const cookies = { '__Host-hangar_session': session };
    const before = runner.calls.length;
    expect((await app.inject({ url: '/api/apps/..%2Fetc/prod', cookies })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/apps/tienda/PROD', cookies })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/audit?origin=bash', cookies })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/audit?user=a%20b', cookies })).statusCode).toBe(400);
    expect(runner.calls.length).toBe(before);
    expect((await app.inject({ url: '/api/nada', cookies })).statusCode).toBe(404);
  });

  it('los accesos al panel son solo para admin', async () => {
    const { app } = await setup();
    const lector = await login(app, 'luis');
    expect((await app.inject({ url: '/api/access', cookies: { '__Host-hangar_session': lector.session } })).statusCode).toBe(403);
    const admin = await login(app, 'ana');
    const events = (await app.inject({ url: '/api/access', cookies: { '__Host-hangar_session': admin.session } })).json() as { kind: string }[];
    expect(events.length).toBeGreaterThan(0);
  });

  it('agrupa filas de status por app y componente', () => {
    const rows = [
      { ref: 'b@qa', type: 'static', domain: 'x', state: 'activa' },
      { ref: 'a/web@prod', type: 'static', domain: 'x', state: 'activa' },
      { ref: 'a/api@prod', type: 'api', domain: 'x', state: 'online' },
      { ref: 'b@prod', type: 'static', domain: 'x', state: 'activa' },
    ] as Parameters<typeof groupStatus>[0];
    const g = groupStatus(rows);
    expect(g.map((x) => [x.name, x.project, x.envs.map((e) => `${e.env}:${e.units.length}`).join(',')])).toEqual([
      ['a', true, 'prod:2'],
      ['b', false, 'prod:1,qa:1'],
    ]);
  });

  describe('nivel 2: acciones', () => {
    const post = async (app: Awaited<ReturnType<typeof setup>>['app'], who: { session: string; csrf: string }, url: string, payload?: object) =>
      app.inject({ method: 'POST', url, cookies: { '__Host-hangar_session': who.session }, headers: { 'x-csrf-token': who.csrf, 'sec-fetch-site': 'same-origin' }, ...(payload ? { payload } : {}) });

    it('el lector no puede actuar; el operador sí, y hangar recibe el comando exacto', async () => {
      const { app, runner } = await setup();
      const lector = await login(app, 'luis');
      expect((await post(app, lector, '/api/apps/api-tienda/qa/restart')).statusCode).toBe(403);
      const op = await login(app, 'pedro');
      const r = await post(app, op, '/api/apps/clinica/qa/api/restart');
      expect(r.statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['restart', 'clinica/api@qa']);
      expect(runner.calls.at(-1)!.actor.username).toBe('pedro');
      expect((await post(app, op, '/api/apps/api-tienda/dev/resume')).statusCode).toBe(200);
      expect((await post(app, op, '/api/apps/api-tienda/qa/migrate')).json()).toMatchObject({ ok: true, result: { ran: ['005-pedidos-estado.sql'] } });
      expect((await post(app, op, '/api/backups/api-tienda/qa/run')).json()).toMatchObject({ result: { file: expect.stringMatching(/^manual-/) } });
    });

    it('rollback a la anterior o a una release elegida; rechaza nombres inválidos', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      const rels = (await app.inject({ url: '/api/apps/api-tienda/prod', cookies: { '__Host-hangar_session': op.session } })).json() as { releases: { release: string; current: boolean }[] };
      const older = rels.releases[3]!.release;
      expect((await post(app, op, '/api/apps/api-tienda/prod/rollback', { release: older })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['rollback', 'api-tienda@prod', older]);
      const after = (await app.inject({ url: '/api/apps/api-tienda/prod', cookies: { '__Host-hangar_session': op.session } })).json() as { releases: { release: string; current: boolean }[] };
      expect(after.releases.find((r) => r.current)!.release).toBe(older);
      const before = runner.calls.length;
      expect((await post(app, op, '/api/apps/api-tienda/prod/rollback', { release: '../../etc' })).statusCode).toBe(400);
      expect(runner.calls.length).toBe(before);
    });

    it('promover a un entorno protegido pide el código TOTP; a uno sin proteger, no', async () => {
      const { app } = await setup();
      const op = await login(app, 'pedro');
      expect((await post(app, op, '/api/apps/api-tienda/promote', { from: 'qa', to: 'demo' })).statusCode).toBe(200);
      const need = await post(app, op, '/api/apps/api-tienda/promote', { from: 'qa', to: 'prod' });
      expect(need.statusCode).toBe(428);
      expect(need.json()).toMatchObject({ reauth: true });
      expect((await post(app, op, '/api/auth/reauth', { code: '000000' })).statusCode).toBe(401);
      advance(1);
      const code = hotp(base32Decode(secrets.pedro!), totpCounter(clock));
      expect((await post(app, op, '/api/auth/reauth', { code })).statusCode).toBe(200);
      expect((await post(app, op, '/api/apps/api-tienda/promote', { from: 'qa', to: 'prod' })).statusCode).toBe(200);
      advance(6);
      expect((await post(app, op, '/api/apps/api-tienda/promote', { from: 'qa', to: 'prod' })).statusCode).toBe(428);
    });

    it('no reinicia la base de un entorno protegido', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      expect((await post(app, op, '/api/apps/api-tienda/prod/db/reset')).statusCode).toBe(403);
      expect(runner.calls.some((c) => c.args[0] === 'db')).toBe(false);
      expect((await post(app, op, '/api/apps/api-tienda/demo/db/reset')).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['db', 'reset', 'api-tienda@demo', '--yes']);
    });
  });

  describe('nivel 3: administración', () => {
    type App = Awaited<ReturnType<typeof setup>>['app'];
    const send = async (app: App, who: { session: string; csrf: string }, method: 'POST' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: object) =>
      app.inject({ method, url, cookies: { '__Host-hangar_session': who.session }, headers: { 'x-csrf-token': who.csrf, 'sec-fetch-site': 'same-origin' }, ...(payload ? { payload } : {}) });
    const get = (app: App, who: { session: string }, url: string) => app.inject({ url, cookies: { '__Host-hangar_session': who.session } });
    const reauth = async (app: App, who: { session: string; csrf: string }, user: string) => {
      advance(1);
      const code = hotp(base32Decode(secrets[user]!), totpCounter(clock));
      expect((await send(app, who, 'POST', '/api/auth/reauth', { code })).statusCode).toBe(200);
    };

    it('solo el admin ve las variables, y fijar una pide TOTP y manda el valor por stdin', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      expect((await get(app, op, '/api/apps/api-tienda/prod/vars')).statusCode).toBe(403);
      expect((await send(app, op, 'PUT', '/api/apps/api-tienda/prod/vars/STRIPE_KEY', { value: 'x' })).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      const list = (await get(app, ana, '/api/apps/api-tienda/prod/vars')).json() as { vars: { key: string; value: string }[] };
      expect(list.vars.find((v) => v.key === 'STRIPE_KEY')!.value).toBe('••••••');
      expect((await send(app, ana, 'PUT', '/api/apps/api-tienda/prod/vars/STRIPE_KEY', { value: 'sk_live_123' })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'PUT', '/api/apps/api-tienda/prod/vars/STRIPE_KEY', { value: 'sk_live_123' })).statusCode).toBe(200);
      const call = runner.calls.at(-1)!;
      expect(call.args).toEqual(['vars', 'set', 'api-tienda@prod', 'STRIPE_KEY', '--stdin']);
      expect(call.input).toBe('sk_live_123');
      expect(JSON.stringify(runner.calls.map((c) => c.args))).not.toContain('sk_live_123');
      expect((await send(app, ana, 'PUT', '/api/apps/api-tienda/prod/vars/MAL%20NOMBRE', { value: 'x' })).statusCode).toBe(400);
      expect((await send(app, ana, 'DELETE', '/api/apps/api-tienda/prod/vars/SMTP_PASSWORD')).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['vars', 'unset', 'api-tienda@prod', 'SMTP_PASSWORD']);
    });

    it('secretos del servidor: solo el admin, con TOTP, por stdin y solo los de la lista (D-108)', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      expect((await get(app, op, '/api/secrets')).statusCode).toBe(403);
      expect((await send(app, op, 'PUT', '/api/secrets/github.token', { value: 'x' })).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      expect((await get(app, ana, '/api/secrets')).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['secret', 'list']);
      expect((await send(app, ana, 'PUT', '/api/secrets/github.token', { value: 'ghp_123' })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'PUT', '/api/secrets/github.token', { value: 'ghp_123' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)).toMatchObject({ args: ['secret', 'set', 'github.token', '--stdin'], input: 'ghp_123' });
      expect(JSON.stringify(runner.calls.map((c) => c.args))).not.toContain('ghp_123');
      expect((await send(app, ana, 'PUT', '/api/secrets/rclone.conf', { value: 'x' })).statusCode).toBe(400);
      expect((await send(app, ana, 'PUT', '/api/secrets/..%2Fserver.yml', { value: 'x' })).statusCode).toBe(400);
      expect((await send(app, ana, 'DELETE', '/api/secrets/telegram.token')).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['secret', 'unset', 'telegram.token']);
    });

    it('conectar repo: solo el admin; las llaves piden TOTP y, si ya hay, el nombre (D-110)', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      expect((await get(app, op, '/api/apps/landing/connect')).statusCode).toBe(403);
      expect((await send(app, op, 'POST', '/api/apps/landing/keys', {})).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      const info = (await get(app, ana, '/api/apps/landing/connect')).json() as { repo: string; keys: { app: string[] }; units: { yaml: string }[] };
      expect(runner.calls.at(-1)!.args).toEqual(['ci', 'setup', 'landing']);
      expect(info.keys.app).toEqual([]);
      expect(info.units[0]!.yaml).toContain('HANGAR_WORKFLOW');
      expect((await send(app, ana, 'POST', '/api/apps/landing/keys', {})).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      const r = await send(app, ana, 'POST', '/api/apps/landing/keys', {});
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(runner.calls.at(-1)!.args).toEqual(['ci', 'keys', 'landing', '--yes']);
      const keys = (r.json() as { result: { keys: { secret: string; privateKey: string }[] } }).result.keys;
      expect(keys.map((k) => k.secret)).toEqual(['HOSTINGER1_DEPLOY_KEY', 'HOSTINGER1_DEPLOY_KEY_PROTECTED']);
      expect(keys[0]!.privateKey).toContain('BEGIN OPENSSH PRIVATE KEY');
      // Ya tiene llaves: reemplazarlas exige escribir el nombre.
      expect((await send(app, ana, 'POST', '/api/apps/landing/keys', {})).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/apps/landing/keys', { confirm: 'landing' })).statusCode).toBe(200);
      expect((await get(app, ana, '/api/apps/Mala/connect')).statusCode).toBe(400);
    });

    it('asistente del workflow: solo admin, JSON por stdin; cambiar ramas pide TOTP (D-116)', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      expect((await send(app, op, 'PUT', '/api/apps/landing/ci', { ci: { output: 'dist' } })).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      const r = await send(app, ana, 'PUT', '/api/apps/landing/ci', { ci: { build: true, build_command: 'npm run build', output: 'dist', working_directory: '.' }, node: '22' });
      expect(r.statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['ci', 'config', 'landing', '--stdin']);
      expect(JSON.parse(runner.calls.at(-1)!.input!)).toEqual({ ci: { build: true, build_command: 'npm run build', output: 'dist', working_directory: '.' }, node: '22' });
      const info = (await get(app, ana, '/api/apps/landing/connect')).json() as { units: { yaml: string; ci: { output?: string }; node: string }[] };
      expect(info.units[0]!.ci.output).toBe('dist');
      expect(info.units[0]!.yaml).toContain('HANGAR_OUTPUT: "dist"');
      expect(info.units[0]!.yaml).toContain('HANGAR_NODE: "22"');
      // Volver al valor por defecto con null; campos desconocidos y valores raros no pasan.
      expect((await send(app, ana, 'PUT', '/api/apps/landing/ci', { ci: { output: null } })).statusCode).toBe(200);
      expect((await send(app, ana, 'PUT', '/api/apps/landing/ci', { ci: { output: '../x' } })).statusCode).toBe(400);
      expect((await send(app, ana, 'PUT', '/api/apps/landing/ci', { ci: { otra: 'x' } })).statusCode).toBe(400);
      expect((await send(app, ana, 'PUT', '/api/apps/landing/ci', { repo: 'x/y' })).statusCode).toBe(400);
      expect((await send(app, ana, 'PUT', '/api/apps/landing/ci', { component: 'Web!', ci: {} })).statusCode).toBe(400);
      expect((await send(app, ana, 'PUT', '/api/apps/landing/ci', { branches: { prod: 'release' } })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      const b = await send(app, ana, 'PUT', '/api/apps/landing/ci', { branches: { prod: 'release' } });
      expect(b.statusCode).toBe(200);
      expect((b.json() as { result: { envs: { env: string; branch?: string }[] } }).result.envs.find((e) => e.env === 'prod')!.branch).toBe('release');
    });

    it('informe del servidor: lo ve cualquier rol y trae el texto para copiar (D-111)', async () => {
      const { app, runner } = await setup();
      const luis = await login(app, 'luis');
      const r = await get(app, luis, '/api/report');
      expect(r.statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['report']);
      const rep = r.json() as { text: string; summary: string; counts: { warnings: number } };
      expect(rep.text).toContain('Informe de hangar · hostinger1');
      expect(rep.text).toContain('== Apps (');
      expect(rep.summary).toContain('seguridad: se recomienda activar');
      expect(rep.counts.warnings).toBeGreaterThan(0);
    });

    it('actualizar hangar: aviso en system, changelog, versión escrita y TOTP (D-109)', async () => {
      const { app, runner } = await setup();
      const op = await login(app, 'pedro');
      const sys = (await get(app, op, '/api/system')).json() as { update?: { latest: string }; workflows_outdated?: string[] };
      expect(sys.update?.latest).toBe('1.1.0');
      expect(sys.workflows_outdated).toEqual(['landing']);
      expect((await get(app, op, '/api/update/check?version=1.1.0')).statusCode).toBe(403);
      expect((await send(app, op, 'POST', '/api/update', { version: '1.1.0', confirm: '1.1.0' })).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      expect((await send(app, ana, 'POST', '/api/update/search')).json()).toMatchObject({ latest: '1.1.0', update_available: true });
      expect(runner.calls.at(-1)!.args).toEqual(['version', '--refresh']);
      const check = (await get(app, ana, '/api/update/check?version=1.1.0')).json() as { check: { changelog: string } };
      expect(check.check.changelog).toContain('1.1.0');
      expect(runner.calls.at(-1)!.args).toEqual(['self-update', '1.1.0', '--check']);
      expect((await get(app, ana, '/api/update/check?version=1.1.0-rc.1')).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/update', { version: '1.1.0', confirm: '1.0.0' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/update', { version: '1.1.0', confirm: '1.1.0' })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'POST', '/api/update', { version: '--rollback', confirm: '--rollback' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/update', { version: '1.1.0', confirm: '1.1.0' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['self-update', '1.1.0', '--background']);
    });

    it('seguridad: todos la ven; cambiarla es de admin, con el nombre del servidor si hay avisos y TOTP (D-112, D-113)', async () => {
      const { app, runner } = await setup();
      const luis = await login(app, 'luis');
      const list = (await get(app, luis, '/api/security')).json() as { measures: { id: string; active: boolean; recommended: boolean; what: string }[] };
      expect(list.measures.map((m) => m.id)).toEqual(['ssh_keys_only', 'ssh_root_key_only', 'ssh_max_tries', 'firewall', 'fail2ban', 'auto_updates']);
      expect(list.measures[0]!.what).toContain('contraseña');
      expect(list.measures.find((m) => m.id === 'firewall')).toMatchObject({ active: false, recommended: true });
      expect((await send(app, luis, 'POST', '/api/security/auto_updates/check', { value: 'off' })).statusCode).toBe(403);
      expect((await send(app, luis, 'POST', '/api/security/auto_updates', { value: 'off', confirm: 'hostinger1' })).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      const check = (await send(app, ana, 'POST', '/api/security/auto_updates/check', { value: 'off' })).json() as { warnings: string[]; confirm?: string };
      expect(check.warnings.join(' ')).toContain('dejan de instalarse solas');
      expect(check.confirm).toBe('hostinger1');
      expect(runner.calls.at(-1)!.args).toEqual(['security', 'set', 'auto_updates', 'off', '--check']);
      expect((await send(app, ana, 'POST', '/api/security/auto_updates', { value: 'sí' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/security/auto_updates/check', { value: 'auto' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/security/auto_updates --yes', { value: 'off' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/security/auto_updates', { value: 'off' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/security/auto_updates', { value: 'off', confirm: 'hostinger1' })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'POST', '/api/security/auto_updates', { value: 'off', confirm: 'hostinger1' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['security', 'set', 'auto_updates', 'off', '--yes']);
      // Sin avisos no hace falta escribir el nombre.
      expect((await send(app, ana, 'POST', '/api/security/ssh_max_tries', { value: 'on' })).statusCode).toBe(200);
    });

    it('usuarios: solo el admin los ve y los cambia, con TOTP; nunca a sí mismo ni al último admin (D-114)', async () => {
      const { app } = await setup();
      const luis = await login(app, 'luis');
      expect((await get(app, luis, '/api/users')).statusCode).toBe(403);
      expect((await send(app, luis, 'POST', '/api/users', { username: 'eva', role: 'admin', password: 'otra clave larga' })).statusCode).toBe(403);
      const ana = await login(app, 'ana');
      const list = (await get(app, ana, '/api/users')).json() as { username: string; me: boolean; role: string }[];
      expect(list.map((u) => u.username)).toEqual(['ana', 'luis', 'pedro']);
      expect(list.find((u) => u.me)!.username).toBe('ana');
      expect(JSON.stringify(list)).not.toMatch(/secret|hash/);

      const body = { username: 'eva', role: 'operador', password: 'una clave larga' };
      expect((await send(app, ana, 'POST', '/api/users', body)).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'POST', '/api/users', { ...body, password: 'corta' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/users', { ...body, username: 'Eva Root' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/users', { ...body, role: 'root' })).statusCode).toBe(400);
      const created = await send(app, ana, 'POST', '/api/users', body);
      expect(created.statusCode).toBe(200);
      const t = created.json() as { username: string; secret: string; uri: string; qr: string };
      expect(t.uri).toContain('otpauth://totp/');
      expect(t.qr).toMatch(/^data:image\/png;base64,/);
      expect((await send(app, ana, 'POST', '/api/users', body)).statusCode).toBe(403);
      secrets['eva'] = t.secret;
      const eva = await login(app, 'eva');
      expect((await get(app, eva, '/api/auth/me')).json()).toMatchObject({ role: 'operador' });

      expect((await send(app, ana, 'PUT', '/api/users/eva/role', { role: 'lector' })).statusCode).toBe(200);
      expect((await get(app, eva, '/api/auth/me')).json()).toMatchObject({ role: 'lector' });
      expect((await send(app, ana, 'PUT', '/api/users/ana/role', { role: 'lector' })).statusCode).toBe(403);
      expect((await send(app, ana, 'DELETE', '/api/users/ana')).statusCode).toBe(403);
      expect((await send(app, ana, 'POST', '/api/users/ana/totp')).statusCode).toBe(403);
      expect((await send(app, ana, 'PUT', '/api/users/nadie/role', { role: 'lector' })).statusCode).toBe(404);

      const reset = await send(app, ana, 'POST', '/api/users/eva/totp');
      expect(reset.statusCode).toBe(200);
      expect((reset.json() as { secret: string }).secret).not.toBe(t.secret);
      expect((await get(app, eva, '/api/auth/me')).statusCode).toBe(401);
      expect((await send(app, ana, 'PUT', '/api/users/luis/password', { password: 'clave nueva de luis' })).statusCode).toBe(200);
      expect((await get(app, luis, '/api/auth/me')).statusCode).toBe(401);
      expect((await send(app, ana, 'DELETE', '/api/users/eva')).statusCode).toBe(200);
      expect((await get(app, ana, '/api/users')).json()).toHaveLength(3);
      const events = (await get(app, ana, '/api/access')).json() as { event: string; detail?: string }[];
      expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['usuario-creado', 'usuario-rol', 'usuario-2fa', 'usuario-contrasena', 'usuario-quitado']));
      expect(JSON.stringify(events)).not.toContain('clave');
    });

    it('restaurar en un entorno protegido pide el nombre y el código', async () => {
      const { app, runner } = await setup();
      const ana = await login(app, 'ana');
      const snap = '20261216.sql.gz';
      expect((await send(app, ana, 'POST', '/api/apps/api-tienda/prod/db/restore', { snapshot: snap })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/apps/api-tienda/prod/db/restore', { snapshot: snap, confirm: 'api-tienda' })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'POST', '/api/apps/api-tienda/prod/db/restore', { snapshot: snap, confirm: 'api-tienda' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['db', 'restore', 'api-tienda@prod', '--snapshot', snap, '--confirm', 'api-tienda']);
      expect((await send(app, ana, 'POST', '/api/apps/api-tienda/qa/db/restore', { snapshot: '../../etc/shadow' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/apps/api-tienda/db/clone', { from: 'prod', to: 'qa' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['db', 'clone', 'api-tienda', '--from', 'prod', '--to', 'qa', '--yes']);
    });

    it('eliminar respaldos y releases pide TOTP, y en prod el nombre de la app; la release activa no se borra', async () => {
      const { app, runner } = await setup();
      const ana = await login(app, 'ana');
      type Files = { files: { ref: string; kind: string; file: string }[] };
      const list = async () => ((await get(app, ana, '/api/backups')).json() as Files).files.filter((f) => f.ref === 'api-tienda@prod' && f.kind === 'daily');
      const { kind, file } = (await list())[0]!;
      const n = (await list()).length;
      expect((await send(app, ana, 'DELETE', '/api/backups/api-tienda/prod', { kind, file })).statusCode).toBe(400);
      expect((await send(app, ana, 'DELETE', '/api/backups/api-tienda/prod', { kind, file, confirm: 'api-tienda' })).statusCode).toBe(428);
      type Rel = { releases: { release: string; current: boolean }[] };
      const rels = async () => ((await get(app, ana, '/api/apps/api-tienda/qa')).json() as Rel).releases;
      const old = (await rels()).find((r) => !r.current)!.release;
      const active = (await rels()).find((r) => r.current)!.release;
      expect((await send(app, ana, 'DELETE', `/api/apps/api-tienda/qa/releases/${old}`, {})).statusCode).toBe(428);
      expect(runner.calls.some((c) => c.args[1] === 'delete')).toBe(false);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'DELETE', '/api/backups/api-tienda/prod', { kind, file, confirm: 'api-tienda' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['backup', 'delete', 'api-tienda@prod', kind, file, '--confirm', 'api-tienda']);
      expect(await list()).toHaveLength(n - 1);
      expect((await send(app, ana, 'DELETE', '/api/backups/api-tienda/prod', { kind, file, confirm: 'api-tienda' })).statusCode).toBe(404);
      expect((await send(app, ana, 'DELETE', `/api/apps/api-tienda/qa/releases/${old}`, {})).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['release', 'delete', 'api-tienda@qa', old, '--yes']);
      expect((await rels()).map((r) => r.release)).not.toContain(old);
      expect((await send(app, ana, 'DELETE', `/api/apps/api-tienda/qa/releases/${active}`, {})).statusCode).toBe(403);
    });

    it('asistente: vista previa sin cambios, crear pide TOTP, y editar pide TOTP solo si toca dominios', async () => {
      const { app, runner } = await setup();
      const ana = await login(app, 'ana');
      const spec = { name: 'reservas', type: 'api', repo: 'mi-org/reservas', environments: [{ name: 'prod', domain: 'api.reservas.cl', branch: 'main' }, { name: 'qa', domain: 'qa-api.reservas.cl', branch: 'qa' }] };
      const pre = (await send(app, ana, 'POST', '/api/apps/preview', spec)).json() as { text: string; changes: unknown[]; dns: { ok: boolean }[] };
      expect(pre.text).toContain('name: reservas');
      expect(pre.changes.length).toBeGreaterThan(0);
      expect(pre.dns.map((d) => d.ok)).toEqual([true, false]);
      expect((await send(app, ana, 'POST', '/api/apps', { ...spec, repo: 'x;rm -rf' })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/apps', spec)).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'POST', '/api/apps', spec)).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['new', 'reservas', '--type', 'api', '--repo', 'mi-org/reservas', '--env', 'prod=api.reservas.cl:main', '--env', 'qa=qa-api.reservas.cl:qa', '--migrations', 'sql', '--apply', '--yes']);
      // Base elegida a mano (D-102): se valida y llega como --database; una inválida se rechaza.
      const withDb = { ...spec, name: 'reservas2', environments: [{ name: 'prod', domain: 'api.reservas2.cl', database: 'reservas_api' }] };
      expect((await send(app, ana, 'POST', '/api/apps', { ...withDb, environments: [{ name: 'prod', domain: 'api.reservas2.cl', database: 'Mal;Nombre' }] })).statusCode).toBe(400);
      expect((await send(app, ana, 'POST', '/api/apps', withDb)).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toContain('prod=reservas_api');
      expect(runner.calls.at(-1)!.args.slice(-6, -2)).toEqual(['--database', 'prod=reservas_api', '--migrations', 'sql']);
      const { text } = (await get(app, ana, '/api/registry/reservas')).json() as { text: string };
      advance(10);
      const same = text.replace('healthcheck: /health', 'healthcheck: /salud');
      expect((await send(app, ana, 'POST', '/api/registry/reservas/preview', { text: same })).json()).toMatchObject({ domainsChanged: false });
      expect((await send(app, ana, 'PATCH', '/api/apps/reservas', { text: same })).statusCode).toBe(200);
      expect(runner.calls.at(-1)).toMatchObject({ args: ['edit', 'reservas', '--stdin', '--yes'], input: same });
      const moved = same.replace('qa-api.reservas.cl', 'pruebas-api.reservas.cl');
      expect((await send(app, ana, 'PATCH', '/api/apps/reservas', { text: moved })).statusCode).toBe(428);
      expect((await send(app, ana, 'PATCH', '/api/apps/reservas', { text: moved.replace('name: reservas', 'name: otra') })).statusCode).toBe(400);
    });

    it('crear y quitar entornos y apps pide TOTP y el nombre escrito', async () => {
      const { app, runner } = await setup();
      const ana = await login(app, 'ana');
      const dry = (await send(app, ana, 'POST', '/api/apps/web-tienda/environments', { name: 'demo', from: 'qa', domains: ['demo.tienda.cl'], dryRun: true })).json();
      expect(dry).toMatchObject({ ok: true, result: { refs: ['web-tienda@demo'] } });
      expect((await send(app, ana, 'POST', '/api/apps/web-tienda/environments', { name: 'demo', from: 'qa', domains: ['demo.tienda.cl'] })).statusCode).toBe(428);
      await reauth(app, ana, 'ana');
      expect((await send(app, ana, 'POST', '/api/apps/web-tienda/environments', { name: 'demo', from: 'qa', domains: ['demo.tienda.cl'] })).json()).toMatchObject({ ok: true, result: { added: { refs: ['web-tienda@demo'] } } });
      expect(runner.calls.at(-1)!.args).toEqual(['apply', 'web-tienda@demo', '--yes']);
      expect((await send(app, ana, 'DELETE', '/api/apps/web-tienda/demo', { confirm: 'otra' })).statusCode).toBe(400);
      expect((await send(app, ana, 'DELETE', '/api/apps/web-tienda/demo', { confirm: 'web-tienda' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['env', 'remove', 'web-tienda@demo', '--yes']);
      expect((await send(app, ana, 'DELETE', '/api/apps/web-tienda/prod', { confirm: 'web-tienda' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['env', 'remove', 'web-tienda@prod', '--confirm', 'web-tienda', '--yes']);
      expect((await send(app, ana, 'DELETE', '/api/apps/landing', { confirm: 'landing' })).statusCode).toBe(200);
      expect(runner.calls.at(-1)!.args).toEqual(['remove', 'landing', '--confirm', 'landing']);
      advance(10);
      expect((await send(app, ana, 'DELETE', '/api/apps/web-tienda', { confirm: 'web-tienda' })).statusCode).toBe(428);
    });
  });
});
