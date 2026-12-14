import { mkdir, readFile, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { findUnit, loadConfig, type ConfigModel } from '../src/config/load';
import type { NginxSettings, ResolvedEnv } from '../src/config/types';
import { exists } from '../src/fsx';
import { createPaths, parseRef } from '../src/naming';
import { basicAuthList, basicAuthRemove, basicAuthSet } from '../src/nginx/basicauth';
import { extraSnippetFile, renderVhost } from '../src/nginx/vhost';
import { apply } from '../src/provision/apply';
import { REPO_ROOT, testEnv, type TestEnv } from './helpers';

// ---------------------------------------------------------------------------
// Render: una prueba por opción de nginx (plan 1.4)
// ---------------------------------------------------------------------------

const planPaths = createPaths(path.join(REPO_ROOT, 'packages/core/test/fixtures/plan'));
const cert = { fullchain: '/etc/letsencrypt/live/x/fullchain.pem', privkey: '/etc/letsencrypt/live/x/privkey.pem' };

let renderEnv: TestEnv;
let model: ConfigModel;
beforeAll(async () => {
  renderEnv = await testEnv();
  model = await loadConfig(planPaths);
});
afterAll(async () => renderEnv.cleanup());

function withNginx(ref: string, nginx: Partial<NginxSettings>): ResolvedEnv {
  const u = findUnit(model, parseRef(ref));
  return { ...u, nginx: { ...u.nginx, cors_origins: [], rate_limit: undefined, basic_auth: false, allow_ips: [], websockets: false, headers: {}, redirects: {}, locations: {}, ...nginx } } as ResolvedEnv;
}

const api = (nginx: Partial<NginxSettings>) => renderVhost(renderEnv.sys, { unit: withNginx('api-tienda@prod', nginx), cert, port: 3001, paused: false, httpOnly: false, mounts: [] });
const web = (nginx: Partial<NginxSettings>) => renderVhost(renderEnv.sys, { unit: withNginx('web-tienda@prod', nginx), cert, paused: false, httpOnly: false, mounts: [] });

/** Bloque `location <match> { … }` del texto. */
function block(text: string, match: string): string {
  const start = text.lastIndexOf(`location ${match} {`);
  if (start < 0) throw new Error(`no está la location ${match}`);
  return text.slice(start, text.indexOf('\n  }', start));
}

describe('vhost: opciones de nginx', () => {
  it('max_body_size en el server y por location', async () => {
    const t = await api({ max_body_size: '5m', locations: { '/api/archivos': { max_body_size: '200m' } } });
    expect(t).toContain('client_max_body_size 5m;');
    expect(block(t, '^~ /api/archivos')).toContain('client_max_body_size 200m;');
  });

  it('proxy_timeout global y por location', async () => {
    const t = await api({ proxy_timeout: '45s', locations: { '/reportes': { proxy_timeout: '300s' } } });
    expect(block(t, '/')).toContain('proxy_read_timeout 45s;');
    expect(block(t, '^~ /reportes')).toContain('proxy_read_timeout 300s;');
    expect(block(t, '^~ /reportes')).toContain('proxy_send_timeout 300s;');
  });

  it('rate_limit con burst, y zona propia por location', async () => {
    const t = await api({ rate_limit: '10r/s', rate_limit_burst: 30, locations: { '/login': { rate_limit: '1r/s', rate_limit_burst: 5 } } });
    expect(block(t, '/')).toContain('limit_req zone=hangar_api_tienda_prod burst=30 nodelay;');
    expect(block(t, '^~ /login')).toMatch(/limit_req zone=\S+ burst=5 nodelay;/);
    expect(block(t, '^~ /login')).not.toContain('zone=hangar_api_tienda_prod ');
  });

  it('cors: solo los orígenes indicados y respuesta al preflight', async () => {
    const t = await api({ cors_origins: ['https://tienda.cl', 'https://www.tienda.cl'] });
    expect(t).toContain('if ($http_origin ~* "^(https://tienda\\.cl|https://www\\.tienda\\.cl)$") {');
    expect(block(t, '/')).toContain('add_header Access-Control-Allow-Origin $hangar_cors_origin always;');
    expect(block(t, '/')).toContain('return 204;');
    expect(await api({})).not.toContain('Access-Control-Allow-Origin');
  });

  it('basic_auth en el server y excepción por location', async () => {
    const t = await api({ basic_auth: true, locations: { '/webhooks': { basic_auth: false } } });
    expect(t).toContain('auth_basic "Acceso restringido";');
    expect(t).toContain('auth_basic_user_file /etc/hangar/secrets/htpasswd/api-tienda-prod;');
    expect(block(t, '^~ /webhooks')).toContain('auth_basic off;');
  });

  it('basic_auth solo en una location', async () => {
    const t = await web({ locations: { '/admin': { basic_auth: true } } });
    expect(block(t, '^~ /admin')).toContain('auth_basic_user_file /etc/hangar/secrets/htpasswd/web-tienda-prod;');
    expect(block(t, '= /index.html')).not.toContain('auth_basic');
  });

  it('allow_ips en el server y por location', async () => {
    const t = await api({ allow_ips: ['203.0.113.0/24'], locations: { '/interno': { allow_ips: ['10.0.0.5'] } } });
    expect(t).toContain('allow 203.0.113.0/24;');
    expect(block(t, '^~ /interno')).toContain('allow 10.0.0.5;\n    deny all;');
  });

  it('websockets agrega Upgrade y Connection', async () => {
    const on = await api({ websockets: true });
    expect(block(on, '/')).toContain('proxy_set_header Upgrade $http_upgrade;');
    expect(block(on, '/')).toContain('proxy_set_header Connection $hangar_connection_upgrade;');
    const loc = await api({ locations: { '/ws': { websockets: true } } });
    expect(block(loc, '^~ /ws')).toContain('proxy_set_header Upgrade $http_upgrade;');
    expect(block(loc, '/')).toContain('proxy_set_header Connection "";');
  });

  it('headers propios en el server y por location', async () => {
    const t = await api({ headers: { 'X-Equipo': 'tienda' }, locations: { '/docs': { headers: { 'X-Frame-Options': 'SAMEORIGIN' } } } });
    expect(block(t, '/')).toContain('add_header X-Equipo "tienda" always;');
    expect(block(t, '^~ /docs')).toContain('add_header X-Frame-Options "SAMEORIGIN" always;');
    expect(block(t, '^~ /docs')).toContain('add_header X-Equipo "tienda" always;');
  });

  it('redirects 301', async () => {
    const t = await web({ redirects: { '/viejo': '/nuevo', '/blog': 'https://blog.tienda.cl' } });
    expect(block(t, '= /viejo')).toContain('return 301 /nuevo;');
    expect(block(t, '= /blog')).toContain('return 301 https://blog.tienda.cl;');
  });

  it('cache_static: caché larga para assets y nada si está apagado', async () => {
    expect(await web({ cache_static: true })).toContain('expires 1y;');
    expect(await web({ cache_static: false })).not.toContain('expires 1y;');
  });

  it('noindex', async () => {
    expect(await web({ noindex: true })).toContain('add_header X-Robots-Tag "noindex, nofollow" always;');
    expect(await web({ noindex: false })).not.toContain('X-Robots-Tag');
  });

  it('extra incluye la copia activa del snippet', async () => {
    const t = await api({ extra: 'tienda-extra.conf' });
    expect(t).toContain('include /etc/hangar/snippets/extra/api-tienda-prod.conf;');
    expect(await api({})).not.toContain('/etc/hangar/snippets/extra/');
  });

  it('template propio recibe el mismo modelo', async () => {
    await renderEnv.put('etc/hangar/templates/mini.conf', 'server { server_name <%= it.serverNames.join(" ") %>; proxy_pass http://127.0.0.1:<%= it.port %>; }\n');
    const t = await api({ template: 'mini.conf' });
    expect(t).toContain('server { server_name api.tienda.cl; proxy_pass http://127.0.0.1:3001; }');
  });
});

// ---------------------------------------------------------------------------
// apply: snippet extra transaccional y basic-auth
// ---------------------------------------------------------------------------

let env: TestEnv;
afterEach(async () => env?.cleanup());

const SERVER = `schema_version: 1
server:
  name: dev
  admin_user: ubuntu
  email: dev@example.com
  timezone: America/Santiago
certs:
  mode: self-signed
`;

const WEB = (extra: boolean) => `name: web-tienda
type: static
defaults:
  nginx:
    basic_auth: true
${extra ? '    extra: tienda.conf\n' : ''}environments:
  qa:
    domain: qa.tienda.cl
`;

async function setup(app: string): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER);
  await t.put('etc/hangar/apps/web-tienda.yml', app);
  await t.put('etc/nginx/sites-enabled/.keep', '');
  t.runner.on('openssl req', async (c) => {
    for (const flag of ['-keyout', '-out']) {
      const file = c.args[c.args.indexOf(flag) + 1]!;
      await mkdir(path.dirname(file), { recursive: true });
      await fsWrite(file, 'PEM');
    }
    return {};
  });
  t.runner.on('openssl passwd', (c) => ({ stdout: `$6$sal$${Buffer.from(String(c.opts.input)).toString('hex')}\n` }));
  return t;
}

const ref = { app: 'web-tienda', env: 'qa' };

describe('nginx.extra', () => {
  it('un snippet que no existe detiene apply antes de tocar Nginx', async () => {
    env = await setup(WEB(true));
    await expect(apply(env.sys, await loadConfig(env.sys.paths), ref)).rejects.toThrow(/no existe el snippet/);
    expect(await exists(env.sys.paths.vhostFile('web-tienda-qa'))).toBe(false);
  });

  it('un snippet roto no queda activo: se restaura la copia anterior y no se recarga', async () => {
    env = await setup(WEB(true));
    await env.put('etc/hangar/nginx/tienda.conf', 'add_header X-Bueno "1";\n');
    await apply(env.sys, await loadConfig(env.sys.paths), ref);
    const active = extraSnippetFile(env.sys, 'web-tienda-qa');
    expect(await readFile(active, 'utf8')).toBe('add_header X-Bueno "1";\n');
    const vhostBefore = await readFile(env.sys.paths.vhostFile('web-tienda-qa'), 'utf8');

    await env.put('etc/hangar/nginx/tienda.conf', 'rompe esto;\n');
    env.runner.on('nginx -t', { exitCode: 1, stderr: 'nginx: [emerg] unknown directive "rompe"' });
    const before = env.runner.calls.length;
    await expect(apply(env.sys, await loadConfig(env.sys.paths), ref)).rejects.toThrow(/rompe/);
    expect(await readFile(active, 'utf8')).toBe('add_header X-Bueno "1";\n');
    expect(await readFile(env.sys.paths.vhostFile('web-tienda-qa'), 'utf8')).toBe(vhostBefore);
    expect(env.runner.commands().slice(before)).not.toContain('systemctl reload nginx');
  });

  it('al quitar extra se borra la copia activa', async () => {
    env = await setup(WEB(true));
    await env.put('etc/hangar/nginx/tienda.conf', 'add_header X-Bueno "1";\n');
    await apply(env.sys, await loadConfig(env.sys.paths), ref);
    await env.put('etc/hangar/apps/web-tienda.yml', WEB(false));
    await apply(env.sys, await loadConfig(env.sys.paths), ref);
    expect(await exists(extraSnippetFile(env.sys, 'web-tienda-qa'))).toBe(false);
  });
});

describe('basic-auth', () => {
  it('set agrega o reemplaza, remove quita y list muestra los usuarios', async () => {
    env = await setup(WEB(false));
    const m = await loadConfig(env.sys.paths);
    await apply(env.sys, m, ref);
    const file = env.sys.paths.htpasswdFile('web-tienda-qa');
    expect(await readFile(file, 'utf8')).toBe('');

    await basicAuthSet(env.sys, m, ref, 'cliente', 'una-clave-larga');
    const r = await basicAuthSet(env.sys, m, ref, 'equipo.qa', undefined);
    expect(r.generated).toMatch(/^[A-Za-z0-9]{20}$/);
    await basicAuthSet(env.sys, m, ref, 'cliente', 'otra-clave-larga');
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines.map((l) => l.split(':')[0])).toEqual(['cliente', 'equipo.qa']);
    expect(lines[0]).toBe(`cliente:$6$sal$${Buffer.from('otra-clave-larga\n').toString('hex')}`);
    // La contraseña nunca va en los argumentos.
    for (const c of env.runner.calls.filter((x) => x.file === 'openssl')) expect(c.args.join(' ')).not.toContain('clave');

    expect(await basicAuthList(env.sys, m, ref)).toEqual([{ ref: 'web-tienda@qa', users: ['cliente', 'equipo.qa'], enabled: true }]);
    await basicAuthRemove(env.sys, m, ref, 'cliente');
    expect((await readFile(file, 'utf8')).startsWith('equipo.qa:')).toBe(true);
    await expect(basicAuthRemove(env.sys, m, ref, 'cliente')).rejects.toThrow(/no existe el usuario/);
  });

  it('valida usuario y contraseña, y no toca nada en --dry-run', async () => {
    env = await setup(WEB(false));
    const m = await loadConfig(env.sys.paths);
    await expect(basicAuthSet(env.sys, m, ref, 'con espacio', 'una-clave-larga')).rejects.toThrow(/usuario inválido/);
    await expect(basicAuthSet(env.sys, m, ref, 'a:b', 'una-clave-larga')).rejects.toThrow(/usuario inválido/);
    await expect(basicAuthSet(env.sys, m, ref, 'cliente', 'corta')).rejects.toThrow(/8 caracteres/);
    const dry = { ...env.sys, dryRun: true, changes: [] };
    await basicAuthSet(dry, m, ref, 'cliente', 'una-clave-larga');
    expect(await exists(env.sys.paths.htpasswdFile('web-tienda-qa'))).toBe(false);
  });
});
