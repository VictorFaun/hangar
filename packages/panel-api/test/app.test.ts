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
  calls: { args: string[]; actor: PanelActor }[] = [];
  private readonly demo = new DemoHangarRunner(now);
  json<T>(args: string[], actor: PanelActor): Promise<T> {
    this.calls.push({ args, actor });
    return this.demo.json<T>(args, actor);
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
});
