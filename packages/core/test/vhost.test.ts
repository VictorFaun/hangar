import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findUnit, loadConfig, type ConfigModel } from '../src/config/load';
import { createPaths, parseRef } from '../src/naming';
import { renderVhost } from '../src/nginx/vhost';
import { REPO_ROOT, testEnv, type TestEnv } from './helpers';

const planPaths = createPaths(path.join(REPO_ROOT, 'packages/core/test/fixtures/plan'));
const cert = { fullchain: '/etc/letsencrypt/live/x/fullchain.pem', privkey: '/etc/letsencrypt/live/x/privkey.pem' };

let env: TestEnv;
let model: ConfigModel;
beforeAll(async () => {
  env = await testEnv();
  model = await loadConfig(planPaths);
});
afterAll(async () => env.cleanup());

const unit = (ref: string) => findUnit(model, parseRef(ref));

describe('vhost: render', () => {
  it('API prod con rate limit, CORS y alias', async () => {
    const text = await renderVhost(env.sys, { unit: unit('api-tienda@prod'), cert, port: 3001, paused: false, httpOnly: false, mounts: [] });
    expect(text).toMatchSnapshot();
    expect(text).toContain('server_name api.tienda.cl;');
    expect(text).toContain('limit_req zone=hangar_api_tienda_prod burst=20 nodelay;');
    expect(text).toContain('proxy_pass http://127.0.0.1:3001;');
    expect(text).toContain('client_max_body_size 20m;');
    expect(text).toContain('if ($http_origin ~* "^(https://tienda\\.cl)$") {');
    expect(text).not.toContain('X-Robots-Tag');
  });

  it('API qa con basic_auth y noindex', async () => {
    const text = await renderVhost(env.sys, { unit: unit('api-tienda@qa'), cert, port: 3002, paused: false, httpOnly: false, mounts: [] });
    expect(text).toContain('auth_basic_user_file /etc/hangar/secrets/htpasswd/api-tienda-qa;');
    expect(text).toContain('add_header X-Robots-Tag "noindex, nofollow" always;');
  });

  it('web con alias redirigidos, SPA y config.json sin caché', async () => {
    const text = await renderVhost(env.sys, { unit: unit('web-tienda@prod'), cert, paused: false, httpOnly: false, mounts: [] });
    expect(text).toMatchSnapshot();
    expect(text).toContain('server_name tienda.cl www.tienda.cl;');
    expect(text).toContain('server_name www.tienda.cl;');
    expect(text).toContain('return 301 https://tienda.cl$request_uri;');
    expect(text).toContain('root /srv/hangar/apps/web-tienda/prod/current;');
    expect(text).toContain('location = /assets/config.json {');
    expect(text).toContain('try_files $uri $uri/ /index.html;');
  });

  it('web same-domain con la API bajo /api', async () => {
    const api = unit('consultorio/api@prod');
    const text = await renderVhost(env.sys, { unit: unit('consultorio/web@prod'), cert, paused: false, httpOnly: false, mounts: [{ unit: api, port: 3010 }] });
    expect(text).toContain('location = /api {');
    expect(text).toContain('location ^~ /api/ {');
    expect(text).toContain('proxy_pass http://127.0.0.1:3010/;');
  });

  it('solo HTTP antes del certificado y página de mantenimiento al pausar', async () => {
    const http = await renderVhost(env.sys, { unit: unit('web-tienda@qa'), paused: false, httpOnly: true, mounts: [] });
    expect(http).toContain('include /etc/hangar/snippets/acme.conf;');
    expect(http).not.toContain('listen 443');
    const paused = await renderVhost(env.sys, { unit: unit('web-tienda@qa'), cert, paused: true, httpOnly: false, mounts: [] });
    expect(paused).toContain('return 503;');
    expect(paused).toContain('error_page 503 /maintenance.html;');
  });
});

describe('vhost: api_paths (D-118)', () => {
  const SERVER = 'schema_version: 1\nserver:\n  name: dev\n  admin_user: ubuntu\n  email: dev@example.com\n  timezone: UTC\ncerts:\n  mode: self-signed\n';
  const CLUB = `name: mi-club
routing: same-domain
api_paths: [/api/v1, /uploads, /socket.io]
components:
  api:
    type: api
    healthcheck: /api/v1/health
    nginx:
      max_body_size: 25m
      locations:
        /socket.io/: { proxy_timeout: 86400s }
  web: { type: static }
environments:
  prod:
    domains: { web: club.example.cl }
`;

  it('cada ruta va a la API sin quitarle el prefijo, con las locations de la API como rutas del dominio', async () => {
    const t = await testEnv();
    try {
      await t.put('etc/hangar/server.yml', SERVER);
      await t.put('etc/hangar/apps/mi-club.yml', CLUB);
      const m = await loadConfig(t.sys.paths);
      expect(m.issues.filter((i) => i.level === 'error')).toEqual([]);
      const api = findUnit(m, parseRef('mi-club/api@prod'));
      const web = findUnit(m, parseRef('mi-club/web@prod'));
      expect(api.url).toBe('https://club.example.cl');
      expect(api.mountedAt?.keep).toEqual(['/api/v1', '/uploads', '/socket.io']);
      const text = await renderVhost(t.sys, { unit: web, cert, paused: false, httpOnly: false, mounts: [{ unit: api, port: 7000 }] });
      for (const p of ['/api/v1', '/uploads', '/socket.io']) {
        expect(text).toContain(`location = ${p} {`);
        expect(text).toContain(`location ^~ ${p}/ {`);
      }
      expect(text).not.toContain('proxy_pass http://127.0.0.1:7000/;');
      expect(text).not.toContain('rewrite ');
      expect(text).toContain('proxy_pass http://127.0.0.1:7000;');
      expect(text).toContain('client_max_body_size 25m;');
      expect(text).toMatch(/location \^~ \/socket\.io\/ \{[^}]*proxy_read_timeout 86400s;/);
      // Una sola location por ruta: Nginx rechaza las repetidas.
      const matches = [...text.slice(text.indexOf('# Web estática')).matchAll(/^\s*location (.+) \{$/gm)].map((x) => x[1]);
      expect(matches.length).toBe(new Set(matches).size);
      expect(text).not.toContain('location = /api {');
      const paused = await renderVhost(t.sys, { unit: web, cert, paused: false, httpOnly: false, mounts: [{ unit: api, port: 7000, paused: true }] });
      expect(paused).toContain('location ^~ /uploads {');
      expect(paused).toContain('return 503');
    } finally {
      await t.cleanup();
    }
  });

  it('errores: con api_path, con path en la API, rutas anidadas y locations fuera de api_paths', async () => {
    const t = await testEnv();
    try {
      await t.put('etc/hangar/server.yml', SERVER);
      await t.put(
        'etc/hangar/apps/mi-club.yml',
        CLUB.replace('api_paths: [/api/v1, /uploads, /socket.io]', 'api_path: /api\napi_paths: [/api, /api/v1]')
          .replace('    type: api\n', '    type: api\n    path: /x\n')
          .replace('/socket.io/: { proxy_timeout: 86400s }', '/otra/: { proxy_timeout: 10s }'),
      );
      const msgs = (await loadConfig(t.sys.paths)).issues.filter((i) => i.level === 'error').map((i) => i.message);
      expect(msgs).toEqual(
        expect.arrayContaining([
          expect.stringContaining('no los dos'),
          expect.stringContaining('la API no lleva "path"'),
          expect.stringContaining('/api/v1 está dentro de /api'),
          expect.stringContaining('/otra/ no está dentro de api_paths'),
        ]),
      );
    } finally {
      await t.cleanup();
    }
  });
});

describe('vhost: PWA, archivos ocultos y redirect_except (D-119, D-120)', () => {
  const SERVER = 'schema_version: 1\nserver:\n  name: dev\n  admin_user: ubuntu\n  email: dev@example.com\n  timezone: UTC\ncerts:\n  mode: self-signed\n';
  const CLUB = `name: mi-club
routing: same-domain
api_paths: [/api/v1, /uploads, /socket.io]
components:
  api:
    type: api
    healthcheck: /api/v1/health
    nginx:
      locations:
        /socket.io/: { proxy_timeout: 86400s }
  web: { type: static, nginx: { cache_static: true } }
environments:
  prod:
    domains: { web: club.example.cl }
    aliases: { web: [viejo.example.cl] }
    redirect_except: { web: [/api/v1, /socket.io, /sw.js, /assets] }
`;

  async function club(text = CLUB) {
    const t = await testEnv();
    await t.put('etc/hangar/server.yml', SERVER);
    await t.put('etc/hangar/apps/mi-club.yml', text);
    const m = await loadConfig(t.sys.paths);
    return { t, m };
  }

  it('una web estática no guarda en caché el service worker ni el manifiesto, sirve .mjs y .webmanifest con su tipo y oculta los dotfiles', async () => {
    const text = await renderVhost(env.sys, { unit: unit('web-tienda@qa'), cert, paused: false, httpOnly: false, mounts: [] });
    for (const f of ['/sw.js', '/ngsw-worker.js', '/ngsw.json']) expect(text).toMatch(new RegExp(`location = ${f.replace(/\./g, '\\.')} \\{[^}]*no-cache`));
    expect(text).toMatch(/location = \/manifest\.webmanifest \{\s*types \{\}\s*default_type application\/manifest\+json;\s*add_header Cache-Control "no-cache";/);
    expect(text).toMatch(/location ~\* \\\.mjs\$ \{\s*types \{\}\s*default_type application\/javascript;/);
    expect(text).toContain('location ~ /\\.(?!well-known/) {');
    // Los dotfiles van antes que cualquier otra regex (en Nginx gana la primera).
    expect(text.indexOf('well-known')).toBeLessThan(text.indexOf('\\.mjs$'));
  });

  it('el alias sirve las rutas exceptuadas como el dominio y redirige lo demás', async () => {
    const { t, m } = await club();
    try {
      expect(m.issues.filter((i) => i.level === 'error')).toEqual([]);
      const web = findUnit(m, parseRef('mi-club/web@prod'));
      const api = findUnit(m, parseRef('mi-club/api@prod'));
      expect(web.redirect_except).toEqual(['/api/v1', '/socket.io', '/sw.js', '/assets']);
      expect(api.redirect_except).toEqual([]);
      const text = await renderVhost(t.sys, { unit: web, cert, paused: false, httpOnly: false, mounts: [{ unit: api, port: 7000 }] });
      const alias = text.slice(text.indexOf('# Alias que redirigen'), text.indexOf('# Web estática'));
      expect(alias).toContain('server_name viejo.example.cl;');
      expect(alias).toContain('location = /api/v1 {');
      expect(alias).toContain('location ^~ /api/v1/ {');
      expect(alias).toMatch(/location \^~ \/socket\.io\/ \{[^}]*proxy_read_timeout 86400s;/);
      expect(alias).toMatch(/location = \/sw\.js \{[^}]*no-cache/);
      // /assets no tiene location propia: se sirve como la raíz de la web.
      expect(alias).toMatch(/location \^~ \/assets \{\s*try_files \$uri \$uri\/ \/index\.html;/);
      expect(alias).toMatch(/location \/ \{\s*return 301 https:\/\/club\.example\.cl\$request_uri;/);
      expect(alias).toContain('root /srv/hangar/apps/mi-club/prod/web/current;');
      expect(alias).not.toMatch(/location ~/);
      // Sin excepciones, el alias sigue siendo una sola redirección.
      const plain = await renderVhost(env.sys, { unit: unit('web-tienda@prod'), cert, paused: false, httpOnly: false, mounts: [] });
      expect(plain.slice(plain.indexOf('# Alias'), plain.indexOf('# Web estática'))).toMatch(/include [^\n]*tls\.conf;\s*return 301/);
    } finally {
      await t.cleanup();
    }
  });

  it('redirect_except sin alias que redirigen avisa', async () => {
    const { t, m } = await club(CLUB.replace("    aliases: { web: [viejo.example.cl] }\n", ''));
    try {
      expect(m.issues.filter((i) => i.message.includes('redirect_except'))).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringContaining('solo se usa con alias que redirigen') })]);
    } finally {
      await t.cleanup();
    }
  });
});
