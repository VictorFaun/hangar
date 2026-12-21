import { mkdir, readFile, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { clearIdCache, exists, isDir, readLink } from '../src/fsx';
import { apply, serverNames } from '../src/provision/apply';
import { envAdd, envRemove, inferDatabase, inferDomain, pause, removeApp, resume } from '../src/provision/lifecycle';
import { projectMerge, projectSplit } from '../src/provision/project';
import { parseUserBlock, varsEditSave, varsList, varsSet, varsUnset } from '../src/provision/vars';
import { readState } from '../src/state';
import { readEnvFile } from '../src/vars';
import { testEnv, type TestEnv } from './helpers';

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

const API = `name: api-tienda
type: api
repo: usuario/api-tienda
environments:
  prod:
    domain: api.tienda.cl
    database: tienda
  qa:
    domain: qa-api.tienda.cl
    branch: qa
    database: tienda_qa
`;

const WEB = `name: web-tienda
type: static
spa: true
environments:
  prod:
    domain: tienda.cl
  qa:
    domain: qa.tienda.cl
`;

const CLINICA = `name: clinica
base_domain: clinica.cl
routing: same-domain
components:
  api:
    type: api
  web:
    type: static
    public_config:
      apiUrl: \${api.url}
environments:
  prod:
    database: clinica
`;

/** MySQL simulado: recuerda bases y usuarios creados. */
function fakeMysql(t: TestEnv) {
  const dbs = new Set<string>();
  const users = new Set<string>();
  t.runner.on('mysql', (c) => {
    const sql = String(c.opts.input ?? '');
    const schema = /SCHEMA_NAME = '([^']+)'/.exec(sql);
    if (schema) return { stdout: dbs.has(schema[1]!) ? `${schema[1]}\n` : '' };
    const inUsers = /WHERE User IN \(([^)]*)\)/.exec(sql);
    if (inUsers) {
      const wanted = [...inUsers[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
      return { stdout: [...users].filter((u) => wanted.includes(u.split('@')[0]!)).join('\n') };
    }
    for (const m of sql.matchAll(/CREATE DATABASE IF NOT EXISTS `([^`]+)`/g)) dbs.add(m[1]!);
    for (const m of sql.matchAll(/DROP DATABASE IF EXISTS `([^`]+)`/g)) dbs.delete(m[1]!);
    for (const m of sql.matchAll(/CREATE USER IF NOT EXISTS '([^']+)'@'([^']+)'/g)) users.add(`${m[1]}@${m[2]}`);
    for (const m of sql.matchAll(/DROP USER IF EXISTS '([^']+)'@'([^']+)'/g)) users.delete(`${m[1]}@${m[2]}`);
    return {};
  });
  return { dbs, users };
}

/** openssl req simulado: crea los archivos del certificado autofirmado. */
function fakeOpenssl(t: TestEnv) {
  t.runner.on('openssl req', async (c) => {
    for (const flag of ['-keyout', '-out']) {
      const file = c.args[c.args.indexOf(flag) + 1]!;
      await mkdir(path.dirname(file), { recursive: true });
      await fsWrite(file, 'PEM');
    }
    return {};
  });
}

async function setup(apps: Record<string, string>): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER);
  for (const [name, text] of Object.entries(apps)) await t.put(`etc/hangar/apps/${name}.yml`, text);
  await t.put('home/hangar-apps/.nvm/versions/node/v24.11.0/bin/node', '');
  await t.put('home/hangar-apps/.nvm/alias/default', '24\n');
  await t.put('etc/nginx/sites-enabled/.keep', '');
  fakeMysql(t);
  fakeOpenssl(t);
  return t;
}

/** Comandos que cambian algo (excluye consultas: ss, nginx -t, openssl x509, pm2 jlist y SELECT de MySQL). */
const mutating = (calls: TestEnv['runner']['calls']) =>
  calls
    .filter((c) => !(c.file === 'mysql' && String(c.opts.input ?? '').startsWith('SELECT')))
    .map((c) => [c.file, ...c.args].join(' '))
    .filter((c) => !/^(ss|nginx -t|openssl x509|git)\b/.test(c) && !c.includes('jlist'));

describe('apply', () => {
  it('provisiona una API: carpetas, base, .env, vhost, certificado y ecosystem; el segundo apply no cambia nada', async () => {
    env = await setup({ 'api-tienda': API });
    const model = await loadConfig(env.sys.paths);
    const r = await apply(env.sys, model, { app: 'api-tienda', env: 'qa' });
    expect(r.changed).toBe(true);
    expect(r.units[0]).toMatchObject({ ref: 'api-tienda@qa', port: 3001, database: { name: 'tienda_qa', created: true, adopted: false } });

    const p = env.sys.paths;
    const id = { app: 'api-tienda', env: 'qa' };
    expect(await isDir(p.releasesDir(id))).toBe(true);
    expect(await isDir(p.logsDir(id))).toBe(true);
    expect(await isDir(p.snapshotsDir(id))).toBe(true);
    const envFile = await readEnvFile(env.sys, id);
    const gen = Object.fromEntries(envFile!.generated.map((e) => [e.key, e.value]));
    expect(gen).toMatchObject({ APP_ENV: 'qa', PORT: '3001', DB_NAME: 'tienda_qa', DB_USER: 'tienda_qa_app', APP_URL: 'https://qa-api.tienda.cl' });
    expect(gen.DB_PASSWORD).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(await readFile(p.envMigrateFile(id), 'utf8')).toContain('DB_USER=tienda_qa_mig');
    const vhost = await readFile(p.vhostFile('api-tienda-qa'), 'utf8');
    expect(vhost).toContain('proxy_pass http://127.0.0.1:3001;');
    expect(vhost).toContain('/etc/ssl/hangar/hangar-api-tienda-qa/fullchain.pem');
    expect(await readLink(p.vhostLink('api-tienda-qa'))).toBe(p.vhostFile('api-tienda-qa'));
    expect(await readFile(p.ecosystemFile(id), 'utf8')).toContain('"name": "api-tienda-qa"');
    expect(await exists(p.nginxGlobalConf)).toBe(true);
    const state = await readState(env.sys);
    expect(state.units['api-tienda-qa']).toMatchObject({ port: 3001, database: 'tienda_qa', db_adopted: false });

    const before = env.runner.calls.length;
    const again = await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' });
    expect(again.changed).toBe(false);
    expect(mutating(env.runner.calls.slice(before))).toEqual([]);
  });

  it('sin entorno aplica todos, con puertos distintos y estables', async () => {
    env = await setup({ 'api-tienda': API });
    const r = await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda' });
    expect(r.units.map((u) => [u.ref, u.port])).toEqual([
      ['api-tienda@prod', 3001],
      ['api-tienda@qa', 3002],
    ]);
  });

  it('--dry-run no escribe nada', async () => {
    env = await setup({ 'api-tienda': API });
    const dry = { ...env.sys, dryRun: true, changes: [] };
    const r = await apply(dry, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' });
    expect(r.changed).toBe(true);
    expect(dry.changes.length).toBeGreaterThan(0);
    expect(await exists(env.sys.paths.envDir({ app: 'api-tienda', env: 'qa' }))).toBe(false);
    expect(await exists(env.sys.paths.vhostFile('api-tienda-qa'))).toBe(false);
    expect(await exists(env.sys.paths.stateFile)).toBe(false);
    expect(env.runner.commands().some((c) => c.startsWith('openssl req') || c.includes('CREATE'))).toBe(false);
  });

  it('--no-nginx no escribe vhosts ni certificados', async () => {
    env = await setup({ 'api-tienda': API });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' }, { noNginx: true });
    expect(await exists(env.sys.paths.vhostFile('api-tienda-qa'))).toBe(false);
    expect(await exists(env.sys.paths.envFile({ app: 'api-tienda', env: 'qa' }))).toBe(true);
  });

  it('web estática y proyecto same-domain: la web envía /api a la API del mismo entorno', async () => {
    env = await setup({ 'web-tienda': WEB, clinica: CLINICA });
    const w = await apply(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda', env: 'prod' });
    expect(w.units[0]!.port).toBeUndefined();
    expect(await exists(env.sys.paths.envFile({ app: 'web-tienda', env: 'prod' }))).toBe(false);
    const c = await apply(env.sys, await loadConfig(env.sys.paths), { app: 'clinica', env: 'prod' });
    expect(c.units.map((u) => u.ref)).toEqual(['clinica/api@prod', 'clinica/web@prod']);
    const vhost = await readFile(env.sys.paths.vhostFile('clinica-web-prod'), 'utf8');
    expect(vhost).toContain('location ^~ /api/');
    expect(vhost).toContain('proxy_pass http://127.0.0.1:3001/;');
    expect(await exists(env.sys.paths.vhostFile('clinica-api-prod'))).toBe(false);
  });

  it('reemplaza un vhost antiguo que sirve el dominio y guarda una copia en legacy/', async () => {
    env = await setup({ 'api-tienda': API });
    const legacy = await env.put('etc/nginx/sites-enabled/tienda-api', 'server {\n  listen 80;\n  server_name qa-api.tienda.cl;\n}\n');
    // Sin --takeover hangar no toca el sitio ajeno (D-099).
    await expect(apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' })).rejects.toThrow(/fuera de hangar.*--takeover/s);
    expect(await exists(legacy)).toBe(true);
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' }, { takeover: true });
    expect(await exists(legacy)).toBe(false);
    expect(await readFile(path.join(env.sys.paths.legacyDir, 'tienda-api'), 'utf8')).toContain('qa-api.tienda.cl');
  });

  it('takeover con un certificado que solo cubre el dominio principal: toma el sitio con ese y pide el que suma el alias (D-121)', async () => {
    env = await setup({ 'web-tienda': WEB.replace('    domain: tienda.cl\n', '    domain: tienda.cl\n    aliases: [viejo.tienda.cl]\n') });
    await env.put('etc/hangar/server.yml', SERVER.replace('mode: self-signed', 'mode: letsencrypt').concat('dns:\n  check: false\n'));
    const legacy = await env.put('etc/nginx/sites-enabled/tienda', 'server {\n  listen 443 ssl;\n  server_name tienda.cl viejo.tienda.cl;\n}\n');
    await env.put('etc/letsencrypt/live/tienda.cl/fullchain.pem', 'PEM');
    env.runner.on('openssl x509', (c) => {
      const file = c.args[c.args.indexOf('-in') + 1]!;
      if (file.includes('hangar-web-tienda-prod')) return { stdout: 'DNS:tienda.cl, DNS:viejo.tienda.cl' };
      return { stdout: 'DNS:tienda.cl' };
    });
    const vhosts: string[] = [];
    env.runner.on('certbot', async (c) => {
      // Cuando certbot corre, el sitio anterior ya no está y el vhost de hangar usa el certificado viejo.
      expect(await exists(legacy)).toBe(false);
      vhosts.push(await readFile(env.sys.paths.vhostFile('web-tienda-prod'), 'utf8'));
      await env.put(`etc/letsencrypt/live/${c.args[c.args.indexOf('--cert-name') + 1]}/fullchain.pem`, 'PEM');
      return {};
    });
    const r = await apply(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda', env: 'prod' }, { takeover: true });
    expect(r.units[0]!.cert).toMatchObject({ name: 'hangar-web-tienda-prod', action: 'issued' });
    expect(vhosts[0]).toContain('/etc/letsencrypt/live/tienda.cl/fullchain.pem');
    expect(vhosts[0]).toContain('include /etc/hangar/snippets/acme.conf;');
    const final = await readFile(env.sys.paths.vhostFile('web-tienda-prod'), 'utf8');
    expect(final).toContain('/etc/letsencrypt/live/hangar-web-tienda-prod/fullchain.pem');
    expect(await readFile(path.join(env.sys.paths.legacyDir, 'tienda'), 'utf8')).toContain('viejo.tienda.cl');
  });

  it('takeover sin ningún certificado del dominio: se detiene sin tocar el sitio', async () => {
    env = await setup({ 'web-tienda': WEB.replace('    domain: tienda.cl\n', '    domain: tienda.cl\n    aliases: [viejo.tienda.cl]\n') });
    await env.put('etc/hangar/server.yml', SERVER.replace('mode: self-signed', 'mode: letsencrypt').concat('dns:\n  check: false\n'));
    const legacy = await env.put('etc/nginx/sites-enabled/tienda', 'server {\n  server_name tienda.cl viejo.tienda.cl;\n}\n');
    await expect(apply(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda', env: 'prod' }, { takeover: true })).rejects.toThrow(/no hay ningún certificado de tienda\.cl/);
    expect(await exists(legacy)).toBe(true);
  });

  it('se detiene si el vhost antiguo sirve también otros dominios', async () => {
    env = await setup({ 'api-tienda': API });
    const legacy = await env.put('etc/nginx/sites-enabled/todo', 'server { server_name qa-api.tienda.cl otro.cl; }\n');
    await expect(apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' }, { takeover: true })).rejects.toThrow(/otro\.cl/);
    expect(await exists(legacy)).toBe(true);
  });

  it('no usa una base que ya existe fuera de hangar sin --takeover, y con --takeover nunca la borra', async () => {
    env = await setup({ 'api-tienda': API });
    const mysql = fakeMysql(env);
    mysql.dbs.add('tienda_qa');
    const model = await loadConfig(env.sys.paths);
    await expect(apply(env.sys, model, { app: 'api-tienda', env: 'qa' })).rejects.toThrow(/la base tienda_qa ya existe.*--takeover/s);
    expect(mysql.users.size).toBe(0);
    const r = await apply(env.sys, model, { app: 'api-tienda', env: 'qa' }, { takeover: true });
    expect(r.units[0]!.database).toEqual({ name: 'tienda_qa', created: false, adopted: true });
    expect((await readState(env.sys)).units['api-tienda-qa']).toMatchObject({ database: 'tienda_qa', db_adopted: true });
    // Ya es de hangar: el siguiente apply no pide --takeover.
    await apply(env.sys, model, { app: 'api-tienda', env: 'qa' });
  });

  it('nunca toca usuarios de MySQL ajenos con el nombre que usaría hangar', async () => {
    env = await setup({ 'api-tienda': API });
    const mysql = fakeMysql(env);
    mysql.users.add('tienda_qa_app@localhost');
    const model = await loadConfig(env.sys.paths);
    await expect(apply(env.sys, model, { app: 'api-tienda', env: 'qa' }, { takeover: true })).rejects.toThrow(/tienda_qa_app y no son de hangar/);
    expect(mysql.dbs.has('tienda_qa')).toBe(false);
  });

  it('no usa una carpeta /srv/hangar/apps/<app> de otra app', async () => {
    env = await setup({ 'api-tienda': API });
    await env.put('etc/passwd', 'root:x:0:0::/root:/bin/bash\nhangar-apps:x:4242:4242::/home/hangar-apps:/bin/bash\n');
    clearIdCache();
    await env.put('srv/hangar/apps/api-tienda/index.js', 'otra app');
    await expect(apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' })).rejects.toThrow(/srv.hangar.apps.api-tienda ya existe y no es de hangar.*api-tienda-2/s);
    expect(await exists(env.sys.paths.envDir({ app: 'api-tienda', env: 'qa' }))).toBe(false);
    clearIdCache();
  });

  it('serverNames lee server_name sin comentarios', () => {
    expect(serverNames('server_name a.cl www.a.cl; # server_name b.cl;\nserver_name _;')).toEqual(['a.cl', 'www.a.cl']);
  });
});

describe('entornos', () => {
  it('deduce dominio y base del entorno nuevo', () => {
    expect(inferDomain('qa-api.tienda.cl', 'qa', 'demo')).toBe('demo-api.tienda.cl');
    expect(inferDomain('qa.tienda.cl', 'qa', 'demo')).toBe('demo.tienda.cl');
    expect(inferDomain('api.tienda.cl', 'prod', 'demo')).toBe('demo-api.tienda.cl');
    expect(inferDomain('tienda.cl', 'prod', 'demo')).toBe('demo.tienda.cl');
    expect(inferDomain('api.otra.cl', 'qa', 'demo')).toBeUndefined();
    expect(inferDatabase('tienda_qa', 'qa', 'demo')).toBe('tienda_demo');
    expect(inferDatabase('tienda', 'prod', 'demo')).toBe('tienda_demo');
  });

  it('env add copia la configuración, deja deploy manual y copia las claves sin valor; env remove borra todo', async () => {
    env = await setup({ 'api-tienda': API });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' });
    await varsSet(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' }, ['JWT_SECRET=abc']);

    const r = await envAdd(env.sys, await loadConfig(env.sys.paths), 'api-tienda', 'demo', { from: 'qa' });
    expect(r.copiedKeys).toEqual(['api-tienda@demo:JWT_SECRET']);
    const yml = await readFile(env.sys.paths.appFile('api-tienda'), 'utf8');
    expect(yml).toMatch(/demo:\n\s+deploy: manual\n\s+domain: demo-api\.tienda\.cl\n\s+database: tienda_demo/);
    const demoEnv = await readEnvFile(env.sys, { app: 'api-tienda', env: 'demo' });
    expect(demoEnv!.userLines).toContain('JWT_SECRET=');

    const model = await loadConfig(env.sys.paths);
    await expect(envRemove(env.sys, model, { app: 'api-tienda', env: 'demo' }, {})).rejects.toThrow(/confirmación/);
    await expect(envRemove(env.sys, model, { app: 'api-tienda', env: 'prod' }, { yes: true })).rejects.toThrow(/--confirm api-tienda/);
    await envRemove(env.sys, model, { app: 'api-tienda', env: 'demo' }, { yes: true });
    expect(await exists(env.sys.paths.envDir({ app: 'api-tienda', env: 'demo' }))).toBe(false);
    expect(await exists(env.sys.paths.vhostFile('api-tienda-demo'))).toBe(false);
    expect((await readState(env.sys)).units['api-tienda-demo']).toBeUndefined();
    expect(await readFile(env.sys.paths.appFile('api-tienda'), 'utf8')).not.toContain('demo:');
    expect(env.runner.commands().some((c) => c.includes('DROP') || c.startsWith('mysql'))).toBe(true);
  });

  it('remove borra la app completa sin dejar restos en /srv/hangar/apps', async () => {
    env = await setup({ 'web-tienda': WEB });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda' });
    const model = await loadConfig(env.sys.paths);
    await expect(removeApp(env.sys, model, 'web-tienda', {})).rejects.toThrow(/--confirm web-tienda/);
    await removeApp(env.sys, model, 'web-tienda', { confirm: 'web-tienda' });
    expect(await exists(env.sys.paths.appDir('web-tienda'))).toBe(false);
    expect(await exists(env.sys.paths.appFile('web-tienda'))).toBe(false);
    expect(await exists(env.sys.paths.vhostFile('web-tienda-prod'))).toBe(false);
    expect(Object.keys((await readState(env.sys)).units)).toEqual([]);
  });

  it('pause muestra mantenimiento y resume lo quita', async () => {
    env = await setup({ 'web-tienda': WEB });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda', env: 'qa' });
    const model = await loadConfig(env.sys.paths);
    await pause(env.sys, model, { app: 'web-tienda', env: 'qa' });
    expect(await readFile(env.sys.paths.vhostFile('web-tienda-qa'), 'utf8')).toContain('return 503;');
    expect((await readState(env.sys)).units['web-tienda-qa']!.paused).toBe(true);
    // apply respeta la pausa
    await apply(env.sys, model, { app: 'web-tienda', env: 'qa' });
    expect(await readFile(env.sys.paths.vhostFile('web-tienda-qa'), 'utf8')).toContain('return 503;');
    await resume(env.sys, model, { app: 'web-tienda', env: 'qa' });
    expect(await readFile(env.sys.paths.vhostFile('web-tienda-qa'), 'utf8')).not.toContain('return 503;');
  });
});

describe('vars', () => {
  it('set, unset y edit sobre el bloque del usuario, con valores ocultos en list', async () => {
    env = await setup({ 'api-tienda': API });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' });
    const model = await loadConfig(env.sys.paths);
    const ref = { app: 'api-tienda', env: 'qa' };
    await varsSet(env.sys, model, ref, ['JWT_SECRET=s3cr3t', 'MSG=hola mundo']);
    await expect(varsSet(env.sys, model, ref, ['PORT=1'])).rejects.toThrow(/la genera hangar/);
    const list = await varsList(env.sys, model, ref);
    expect(list.vars.find((v) => v.key === 'JWT_SECRET')!.value).toBe('••••••');
    expect(JSON.stringify(list)).not.toContain('s3cr3t');
    const u = await varsUnset(env.sys, model, ref, ['MSG', 'NOEXISTE']);
    expect(u.missing).toEqual(['NOEXISTE']);
    await varsEditSave(env.sys, model, ref, '# comentario\nA=1\nB="dos tres"\n');
    const f = await readEnvFile(env.sys, ref);
    expect(f!.userLines).toEqual(['# comentario', 'A=1', 'B="dos tres"']);
    expect(f!.generated.find((e) => e.key === 'PORT')!.value).toBe('3001');
    // Sin clave age se avisa que no hay copia cifrada
    expect(env.logs.some((l) => l.includes('no se guarda copia cifrada'))).toBe(true);
  });

  it('parseUserBlock rechaza líneas inválidas, claves generadas y repetidas', () => {
    expect(() => parseUserBlock('no es variable', [])).toThrow(/línea 1/);
    expect(() => parseUserBlock('PORT=1', ['PORT'])).toThrow(/la genera hangar/);
    expect(() => parseUserBlock('A=1\nA=2', [])).toThrow(/repetida/);
  });

  it('una web no tiene .env', async () => {
    env = await setup({ 'web-tienda': WEB });
    await expect(varsList(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda', env: 'qa' })).rejects.toThrow(/es una web/);
  });
});

describe('project merge y split', () => {
  it('une dos apps en un proyecto conservando puertos, bases y certificados, y lo vuelve a separar', async () => {
    env = await setup({ 'api-tienda': API, 'web-tienda': WEB });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda' });
    await apply(env.sys, await loadConfig(env.sys.paths), { app: 'web-tienda' });
    const p = env.sys.paths;
    await env.put('srv/hangar/apps/api-tienda/qa/releases/20261213-183005-a1b2c3d/index.js', '');

    const r = await projectMerge(env.sys, await loadConfig(p), ['api-tienda', 'web-tienda'], 'tienda');
    expect(r.moved).toContainEqual({ from: 'api-tienda@qa', to: 'tienda/api@qa' });
    expect(await exists(p.appFile('api-tienda'))).toBe(false);
    expect(await exists(p.appDir('api-tienda'))).toBe(false);
    expect(await exists(path.join(p.envDir({ app: 'tienda', env: 'qa', component: 'api' }), 'releases', '20261213-183005-a1b2c3d', 'index.js'))).toBe(true);
    const state = await readState(env.sys);
    expect(state.units['tienda-api-qa']).toMatchObject({ port: 3002, cert_name: 'hangar-api-tienda-qa', cert_owned: true });
    expect(state.units['api-tienda-qa']).toBeUndefined();
    expect(await exists(p.vhostFile('api-tienda-qa'))).toBe(false);
    const vhost = await readFile(p.vhostFile('tienda-api-qa'), 'utf8');
    expect(vhost).toContain('server_name qa-api.tienda.cl;');
    expect(vhost).toContain('/etc/ssl/hangar/hangar-api-tienda-qa/');
    expect((await readEnvFile(env.sys, { app: 'tienda', component: 'api', env: 'qa' }))!.generated.find((e) => e.key === 'DB_NAME')!.value).toBe('tienda_qa');

    const s = await projectSplit(env.sys, await loadConfig(p), 'tienda');
    expect(s.registries.sort()).toEqual(['tienda-api', 'tienda-web']);
    expect(await exists(p.appFile('tienda'))).toBe(false);
    expect(await exists(p.appDir('tienda'))).toBe(false);
    expect(await exists(path.join(p.envDir({ app: 'tienda-api', env: 'qa' }), 'releases', '20261213-183005-a1b2c3d'))).toBe(true);
    const model = await loadConfig(p);
    expect(model.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(model.apps.get('tienda-api')!.units.find((u) => u.env === 'qa')!.domain).toBe('qa-api.tienda.cl');
    expect((await readState(env.sys)).units['tienda-api-qa']!.port).toBe(3002);
  });

  it('split resuelve referencias y exige dominio propio en same-domain', async () => {
    env = await setup({ clinica: CLINICA });
    await expect(projectSplit(env.sys, await loadConfig(env.sys.paths), 'clinica')).rejects.toThrow(/same-domain/);
  });
});
