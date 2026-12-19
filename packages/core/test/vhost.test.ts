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
