import { mkdir, readFile, readdir, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { GateExit } from '../src/errors';
import { extractPackage, PackageError, receivePackage, safeEntryPath, symlinkInside } from '../src/deploy/extract';
import { gateCode, parseGateCommand, parseGateKey, parseScope, resolveTargets, runGate } from '../src/deploy/gate';
import { WORKFLOW_REVISION } from '../src/ci';
import { outdatedWorkflows, readWorkflowRecords } from '../src/workflows';
import { activateRelease, currentRelease, listReleases, promote, rollback } from '../src/deploy/release';
import { exists, isDir, readLink } from '../src/fsx';
import { apply } from '../src/provision/apply';
import { readState } from '../src/state';
import { fakeNet, testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

// ---------------------------------------------------------------------------
// Tar armado a mano (para poder probar entradas maliciosas que `tar` no generaría)
// ---------------------------------------------------------------------------

interface Entry {
  name: string;
  type?: '0' | '1' | '2' | '3' | '5';
  body?: string;
  link?: string;
  mode?: number;
}

function header(e: Entry): Buffer {
  const h = Buffer.alloc(512);
  const put = (s: string, off: number, len: number) => h.write(s.slice(0, len), off, 'utf8');
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, '0') + '\0';
  put(e.name, 0, 100);
  put(oct(e.mode ?? (e.type === '5' ? 0o755 : 0o644), 8), 100, 8);
  put(oct(0, 8), 108, 8);
  put(oct(0, 8), 116, 8);
  put(oct(Buffer.byteLength(e.body ?? ''), 12), 124, 12);
  put(oct(1_700_000_000, 12), 136, 12);
  h.fill(' ', 148, 156);
  put(e.type ?? '0', 156, 1);
  if (e.link) put(e.link, 157, 100);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  let sum = 0;
  for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function tarGz(entries: Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    parts.push(header(e));
    const body = Buffer.from(e.body ?? '');
    if (body.length > 0) parts.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

async function pkg(t: TestEnv, entries: Entry[]): Promise<string> {
  return t.put(`pkg-${Math.random().toString(36).slice(2)}.tar.gz`, '').then(async (f) => {
    await fsWrite(f, tarGz(entries));
    return f;
  });
}

describe('extracción segura', () => {
  it('normaliza y valida rutas', () => {
    expect(safeEntryPath('./a/b.js')).toBe('a/b.js');
    expect(safeEntryPath('./')).toBe('');
    for (const bad of ['/etc/passwd', '../x', 'a/../../x', 'C:/x', 'a\\b']) expect(() => safeEntryPath(bad)).toThrow(PackageError);
    expect(symlinkInside('a/b', '../c')).toBe(true);
    expect(symlinkInside('a/b', '../../c')).toBe(false);
    expect(symlinkInside('a', '/etc/passwd')).toBe(false);
  });

  it('extrae archivos, carpetas, enlaces internos y enlaces duros', async () => {
    env = await testEnv();
    const f = await pkg(env, [
      { name: './', type: '5' },
      { name: './index.html', body: '<html>' },
      { name: './bin/run.sh', body: '#!/bin/sh', mode: 0o4755 },
      { name: './assets', type: '5' },
      { name: './assets/main.js', body: 'x' },
      { name: './alias.js', type: '2', link: 'assets/main.js' },
      { name: './copia.html', type: '1', link: 'index.html' },
    ]);
    const dest = path.join(env.root, 'rel');
    const r = await extractPackage(f, dest);
    expect(r.bytes).toBe(16);
    expect(await readFile(path.join(dest, 'index.html'), 'utf8')).toBe('<html>');
    expect(await readFile(path.join(dest, 'copia.html'), 'utf8')).toBe('<html>');
    expect((await readLink(path.join(dest, 'alias.js')))!.replace(/\\/g, '/')).toBe('assets/main.js');
  });

  const bad: [string, Entry[]][] = [
    ['ruta absoluta', [{ name: '/etc/cron.d/x', body: 'x' }]],
    ['ruta con ..', [{ name: '../../x', body: 'x' }]],
    ['enlace simbólico hacia afuera', [{ name: 'l', type: '2', link: '../../../etc' }]],
    ['enlace simbólico absoluto', [{ name: 'l', type: '2', link: '/etc/passwd' }]],
    ['escritura a través de un enlace', [{ name: 'd', type: '2', link: 'sub' }, { name: 'sub', type: '5' }, { name: 'd/x', body: 'x' }]],
    ['enlace duro hacia afuera', [{ name: 'h', type: '1', link: '../../etc/passwd' }]],
    ['dispositivo', [{ name: 'dev', type: '3' }]],
  ];
  for (const [what, entries] of bad) {
    it(`rechaza ${what} y no deja la release a medias`, async () => {
      env = await testEnv();
      const f = await pkg(env, [{ name: 'ok.txt', body: 'ok' }, ...entries]);
      const dest = path.join(env.root, 'rel');
      await expect(extractPackage(f, dest)).rejects.toBeInstanceOf(PackageError);
      expect(await exists(dest)).toBe(false);
      expect(await exists(path.join(env.root, 'etc'))).toBe(false);
    });
  }

  it('rechaza lo que no es .tar.gz y paquetes que superan el máximo', async () => {
    env = await testEnv();
    const f = await env.put('x.tar.gz', 'no soy un tar');
    await expect(extractPackage(f, path.join(env.root, 'rel'))).rejects.toBeInstanceOf(PackageError);
    const big = (async function* () {
      for (let i = 0; i < 5; i++) yield new Uint8Array(1024);
    })();
    await expect(receivePackage(env.sys, big, 3000)).rejects.toThrow(/supera/);
    expect((await readdir(env.sys.paths.tmpDir)).length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// ci-gate
// ---------------------------------------------------------------------------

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
repo: Usuario/api-tienda
healthcheck: /health
environments:
  prod:
    domain: api.tienda.cl
    branch: main
  qa:
    domain: qa-api.tienda.cl
    branch: qa
    keep_releases: 2
  demo:
    domain: demo-api.tienda.cl
    deploy: manual
`;

const WEB = `name: web-tienda
type: static
repo: usuario/web-tienda
spa: true
environments:
  prod:
    domain: tienda.cl
    branch: main
    public_config:
      apiUrl: https://api.tienda.cl
  qa:
    domain: qa.tienda.cl
    branch: qa
    public_config:
      apiUrl: https://qa-api.tienda.cl
`;

async function setup(): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER);
  await t.put('etc/hangar/apps/api-tienda.yml', API);
  await t.put('etc/hangar/apps/web-tienda.yml', WEB);
  await t.put('home/hangar-apps/.nvm/versions/node/v24.11.0/bin/node', '');
  await t.put('home/hangar-apps/.nvm/alias/default', '24\n');
  await t.put('etc/nginx/sites-enabled/.keep', '');
  t.runner.on('mysql', { stdout: '' });
  t.runner.on('openssl req', async (c) => {
    for (const flag of ['-keyout', '-out']) {
      const file = c.args[c.args.indexOf(flag) + 1]!;
      await mkdir(path.dirname(file), { recursive: true });
      await fsWrite(file, 'PEM');
    }
    return {};
  });
  t.runner.on('curl', { stdout: '200' });
  await apply(t.sys, await loadConfig(t.sys.paths), { app: 'api-tienda' });
  await apply(t.sys, await loadConfig(t.sys.paths), { app: 'web-tienda' });
  return t;
}

const API_PKG: Entry[] = [
  { name: 'package.json', body: JSON.stringify({ name: 'x', main: 'server.js' }) },
  { name: 'package-lock.json', body: '{"lockfileVersion":3}' },
  { name: 'server.js', body: 'require("http")' },
];

function io(entries: Entry[] = API_PKG) {
  const output: string[] = [];
  const data = tarGz(entries);
  return {
    output,
    io: {
      stdin: (async function* () {
        yield new Uint8Array(data);
      })(),
      write: (s: string) => output.push(s),
    },
  };
}

function lastResult(output: string[]): { ok: boolean; code: number; results: { ref: string; release: string; result: string }[] } {
  const line = output.join('').split('\n').find((l) => l.startsWith('HANGAR_RESULT '))!;
  return JSON.parse(line.slice('HANGAR_RESULT '.length));
}

describe('ci-gate: protocolo', () => {
  it('valida el alcance y los argumentos', () => {
    expect(parseScope(['--scope=protected'])).toBe('protected');
    expect(() => parseScope(['--scope=root'])).toThrow();
    expect(() => parseScope([])).toThrow();
    // D-110: las llaves de una app agregan --app=<app>, y nada más.
    expect(parseGateKey(['--scope=standard'])).toEqual({ scope: 'standard' });
    expect(parseGateKey(['--scope=standard', '--app=clinica'])).toEqual({ scope: 'standard', app: 'clinica' });
    expect(() => parseScope(['--scope=standard', '--app=clinica'])).toThrow();
    for (const bad of [['--app=clinica'], ['--scope=standard', '--app=Clinica'], ['--scope=standard', '--app=a', '--app=b'], ['--scope=standard', '--app=a', 'x'], ['--scope=standard', '--app=../x'], ['--scope=standard', '--app=']]) {
      expect(() => parseGateKey(bad), bad.join(' ')).toThrow();
    }
    expect(parseGateCommand('ping')).toEqual({ cmd: 'ping' });
    expect(parseGateCommand('deploy clinica/api a1b2c3d qa mi-org/clinica')).toMatchObject({ unit: { app: 'clinica', component: 'api' }, commit: 'a1b2c3d' });
    expect(parseGateCommand('deploy clinica/api a1b2c3d qa mi-org/clinica')).not.toHaveProperty('workflow');
    // D-107: los workflows generados mandan su revisión; con entorno explícito también.
    expect(parseGateCommand('deploy api a1b2c3d main a/b --workflow=2')).toMatchObject({ workflow: 2 });
    expect(parseGateCommand('deploy api a1b2c3d main a/b demo --workflow=2')).toMatchObject({ env: 'demo', workflow: 2 });
    for (const bad of ['deploy api a1b2c3d main a/b --workflow=x', 'deploy api a1b2c3d main a/b --workflow=0', 'deploy api a1b2c3d main a/b --workflow=2 --workflow=3', 'deploy api a1b2c3d main a/b --otra=1', 'deploy app XYZ qa a/b', 'deploy app a1b2c3d qa;rm a/b', 'deploy app a1b2c3d qa a/b $(id)', 'resolve ../x main', 'rm -rf /', '']) {
      expect(() => parseGateCommand(bad)).toThrow();
      try {
        parseGateCommand(bad);
      } catch (e) {
        expect(gateCode(e)).toBe(GateExit.INVALID);
      }
    }
  });

  it('resuelve destinos por rama, respeta manual y exige coincidencia de rama con entorno explícito', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    expect(resolveTargets(model, { app: 'api-tienda' }, 'qa').map((u) => u.env)).toEqual(['qa']);
    expect(resolveTargets(model, { app: 'api-tienda' }, 'cualquiera', 'demo').map((u) => u.env)).toEqual(['demo']);
    expect(() => resolveTargets(model, { app: 'api-tienda' }, 'feature')).toThrow(expect.objectContaining({ code: GateExit.NO_TARGET }));
    expect(() => resolveTargets(model, { app: 'api-tienda' }, 'qa', 'prod')).toThrow(expect.objectContaining({ code: GateExit.FORBIDDEN }));
    const out: string[] = [];
    await runGate(env.sys, 'standard', 'resolve api-tienda main', { stdin: (async function* () {})(), write: (s) => out.push(s) });
    expect(JSON.parse(out.join(''))).toMatchObject({ protected: true, github_environment: 'production', environments: 'prod' });
  });

  it('la llave standard no puede desplegar en prod, y el repo debe coincidir', async () => {
    env = await setup();
    await expect(runGate(env.sys, 'standard', 'deploy api-tienda a1b2c3d main usuario/api-tienda', io().io)).rejects.toMatchObject({ code: GateExit.FORBIDDEN });
    await expect(runGate(env.sys, 'protected', 'deploy api-tienda a1b2c3d main otro/api-tienda', io().io)).rejects.toMatchObject({ code: GateExit.FORBIDDEN });
    expect(await exists(path.join(env.sys.paths.envDir({ app: 'api-tienda', env: 'prod' }), 'current'))).toBe(false);
  });

  it('la llave de una app solo sirve para esa app (D-110)', async () => {
    env = await setup();
    await expect(runGate(env.sys, { scope: 'protected', app: 'otra-app' }, 'resolve api-tienda main', io().io)).rejects.toMatchObject({ code: GateExit.FORBIDDEN });
    await expect(runGate(env.sys, { scope: 'standard', app: 'otra-app' }, 'deploy api-tienda a1b2c3d4e5 qa usuario/api-tienda', io().io)).rejects.toThrow(/esta llave es de otra-app/);
    expect(await runGate(env.sys, { scope: 'standard', app: 'otra-app' }, 'ping', io().io)).toBe(0);
    const { io: i, output } = io();
    expect(await runGate(env.sys, { scope: 'standard', app: 'api-tienda' }, 'deploy api-tienda a1b2c3d4e5 qa usuario/api-tienda', i), output.join('')).toBe(0);
    // Sigue valiendo la regla de los entornos protegidos.
    await expect(runGate(env.sys, { scope: 'standard', app: 'api-tienda' }, 'deploy api-tienda a1b2c3d main usuario/api-tienda', io().io)).rejects.toMatchObject({ code: GateExit.FORBIDDEN });
  });
});

describe('deploy', () => {
  it('despliega una API: extrae, enlaza .env y logs, npm ci, symlink relativo, reload y healthcheck', async () => {
    env = await setup();
    const { io: i, output } = io();
    const code = await runGate(env.sys, 'standard', 'deploy api-tienda a1b2c3d4e5 qa usuario/api-tienda', i);
    expect(code, output.join('')).toBe(0);
    const r = lastResult(output);
    expect(r.results[0]).toMatchObject({ ref: 'api-tienda@qa', release: '20261213-183005-a1b2c3d', result: 'ok' });
    const id = { app: 'api-tienda', env: 'qa' };
    expect(await readLink(env.sys.paths.currentLink(id))).toMatch(/releases[\\/]20261213-183005-a1b2c3d$/);
    const rel = env.sys.paths.releaseDir(id, '20261213-183005-a1b2c3d');
    expect(await readLink(path.join(rel, '.env'))).toMatch(/shared[\\/]\.env$/);
    expect(await exists(path.join(rel, '.env.migrate'))).toBe(false);
    const cmds = env.runner.commands();
    expect(cmds.some((c) => /npm ci --omit=dev/.test(c))).toBe(true);
    expect(cmds.some((c) => /pm2 startOrReload/.test(c))).toBe(true);
    expect(await readFile(env.sys.paths.ecosystemFile(id), 'utf8')).toContain('"script": "server.js"');
    const st = (await readState(env.sys)).units['api-tienda-qa']!;
    expect(st).toMatchObject({ current: '20261213-183005-a1b2c3d', last_deploy: { result: 'ok', commit: 'a1b2c3d4e5', branch: 'qa', origin: 'cli' } });
    expect(await readdir(env.sys.paths.tmpDir)).toEqual([]);
    // Sin --workflow: workflow corto antiguo (revisión 1), que doctor marca como antiguo.
    expect(await readWorkflowRecords(env.sys)).toMatchObject({ 'api-tienda@qa': { revision: 1, repo: 'usuario/api-tienda' } });
    expect(await outdatedWorkflows(env.sys)).toEqual(['api-tienda@qa']);
    // La revisión se anota antes de recibir el paquete (aquí vacío, así que el deploy no sigue).
    await runGate(env.sys, 'standard', `deploy api-tienda a1b2c3d4e6 qa usuario/api-tienda --workflow=${WORKFLOW_REVISION}`, io().io).catch(() => undefined);
    expect(await outdatedWorkflows(env.sys)).toEqual([]);
  });

  it('reutiliza node_modules si package-lock.json no cambió', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    const u = model.apps.get('api-tienda')!.units.find((x) => x.env === 'qa')!;
    const id = { app: 'api-tienda', env: 'qa' };
    for (const [i, rel] of ['20261213-100000-aaaaaaa', '20261213-110000-bbbbbbb'].entries()) {
      const dir = env.sys.paths.releaseDir(id, rel);
      await extractPackage(await pkg(env, API_PKG), dir);
      if (i === 0) await mkdir(path.join(dir, 'node_modules'));
      // npm ci simulado: crea node_modules
      env.runner.on((c) => c.file.endsWith('npm'), async (c) => {
        await mkdir(path.join(String(c.opts.cwd), 'node_modules'), { recursive: true });
        return {};
      });
      await activateRelease(env.sys, u, rel, { meta: { commit: rel.slice(-7), created_at: '' } });
    }
    expect(env.runner.commands().filter((c) => c.startsWith('cp -al')).length).toBe(1);
  });

  it('shared_dirs: apply crea las carpetas y cada release las enlaza antes de instalar (D-117)', async () => {
    env = await setup();
    await env.put('etc/hangar/apps/api-tienda.yml', API.replace('healthcheck: /health\n', 'healthcheck: /health\nshared_dirs: [uploads, storage/private]\n'));
    const model = await loadConfig(env.sys.paths);
    await apply(env.sys, model, { app: 'api-tienda' });
    const u = model.apps.get('api-tienda')!.units.find((x) => x.env === 'qa')!;
    const id = { app: 'api-tienda', env: 'qa' };
    expect(await isDir(path.join(env.sys.paths.sharedDir(id), 'uploads'))).toBe(true);
    expect(await isDir(path.join(env.sys.paths.sharedDir(id), 'storage', 'private'))).toBe(true);
    await fsWrite(path.join(env.sys.paths.sharedDir(id), 'uploads', 'foto.jpg'), 'x');
    const rel = '20261213-100000-aaaaaaa';
    const dir = env.sys.paths.releaseDir(id, rel);
    // El paquete trae su propia carpeta uploads con un archivo: se reemplaza por el enlace.
    await extractPackage(await pkg(env, [...API_PKG, { name: 'uploads/', type: '5' }, { name: 'uploads/viejo.jpg', body: 'y' }]), dir);
    await activateRelease(env.sys, u, rel, { meta: { commit: 'aaaaaaa', created_at: '' } });
    expect(await readLink(path.join(dir, 'uploads'))).toMatch(/shared[\\/]uploads$/);
    expect(await readLink(path.join(dir, 'storage', 'private'))).toMatch(/shared[\\/]storage[\\/]private$/);
    expect(await readdir(path.join(dir, 'uploads'))).toEqual(['foto.jpg']);
    expect(env.logs.some((l) => /trae archivos en uploads/.test(l))).toBe(true);
  });

  it('si el healthcheck falla vuelve sola a la release anterior (código 5)', async () => {
    env = await setup();
    expect(await runGate(env.sys, 'standard', 'deploy api-tienda aaaaaaa qa usuario/api-tienda', io().io)).toBe(0);
    env.sys.now = () => new Date(Date.UTC(2026, 11, 13, 19, 0, 0));
    env.sys.net = fakeNet({ fetch: (async () => new Response('caído', { status: 500 })) as typeof fetch });
    const { io: i, output } = io();
    const code = await runGate(env.sys, 'standard', 'deploy api-tienda bbbbbbb qa usuario/api-tienda', i);
    expect(code).toBe(GateExit.DEPLOY_REVERTED);
    expect(lastResult(output).results[0]!.result).toBe('reverted');
    const id = { app: 'api-tienda', env: 'qa' };
    expect(path.basename((await readLink(env.sys.paths.currentLink(id)))!)).toBe('20261213-183005-aaaaaaa');
    const st = (await readState(env.sys)).units['api-tienda-qa']!;
    expect(st.current).toBe('20261213-183005-aaaaaaa');
    expect(st.last_deploy!.result).toBe('reverted');
  });

  it('si el healthcheck falla por un problema conocido, el mensaje explica cómo arreglarlo', async () => {
    env = await setup();
    env.sys.net = fakeNet({
      fetch: (async () => new Response('{"error":"Server requested authentication using caching_sha2_password, which needs the server\'s RSA public key."}', { status: 500 })) as typeof fetch,
    });
    const { io: i, output } = io();
    expect(await runGate(env.sys, 'standard', 'deploy api-tienda ccccccc qa usuario/api-tienda', i)).toBe(GateExit.DEPLOY_REVERTED);
    const message = (lastResult(output).results[0] as { message?: string }).message ?? '';
    expect(message).toContain('respondió 500: la app no se puede autenticar en MySQL 8');
    expect(message).toContain('allowPublicKeyRetrieval: true');
    expect((await readState(env.sys)).units['api-tienda-qa']!.last_deploy!.message).toContain('allowPublicKeyRetrieval');
  });

  it('despliega una web con su config.json y la comprueba en el Nginx local', async () => {
    env = await setup();
    const web = [{ name: 'index.html', body: '<html>' }];
    expect(await runGate(env.sys, 'standard', 'deploy web-tienda abcdef1 qa usuario/web-tienda', io(web).io)).toBe(0);
    const cfg = path.join(env.sys.paths.currentLink({ app: 'web-tienda', env: 'qa' }), 'assets', 'config.json');
    expect(JSON.parse(await readFile(cfg, 'utf8'))).toEqual({ apiUrl: 'https://qa-api.tienda.cl' });
    expect(env.runner.commands().some((c) => c.includes('--resolve qa.tienda.cl:443:127.0.0.1'))).toBe(true);
    // Sin index.html se rechaza antes de activar.
    env.sys.now = () => new Date(Date.UTC(2026, 11, 13, 20, 0, 0));
    const { io: i, output } = io([{ name: 'otro.html', body: 'x' }]);
    expect(await runGate(env.sys, 'standard', 'deploy web-tienda abcdef2 qa usuario/web-tienda', i)).not.toBe(0);
    expect(output.join('')).toContain('index.html');
  });

  it('rollback, releases, limpieza según keep_releases y promote con config.json propio', async () => {
    env = await setup();
    const web = [{ name: 'index.html', body: '<html>' }];
    const times = [10, 11, 12, 13];
    for (const h of times) {
      env.sys.now = () => new Date(Date.UTC(2026, 11, 13, h, 0, 0));
      expect(await runGate(env.sys, 'standard', `deploy api-tienda ${h}aaaaa qa usuario/api-tienda`, io().io)).toBe(0);
    }
    const model = await loadConfig(env.sys.paths);
    let rows = await listReleases(env.sys, model, { app: 'api-tienda', env: 'qa' });
    // keep_releases: 2 → quedan la activa y la anterior
    expect(rows.map((r) => r.release)).toEqual(['20261213-130000-13aaaaa', '20261213-120000-12aaaaa']);
    await rollback(env.sys, model, { app: 'api-tienda', env: 'qa' });
    rows = await listReleases(env.sys, model, { app: 'api-tienda', env: 'qa' });
    expect(rows.find((r) => r.current)!.release).toBe('20261213-120000-12aaaaa');

    // promote web qa → prod (protegido: exige confirmación)
    env.sys.now = () => new Date(Date.UTC(2026, 11, 13, 14, 0, 0));
    expect(await runGate(env.sys, 'standard', 'deploy web-tienda abcdef1 qa usuario/web-tienda', io(web).io)).toBe(0);
    await expect(promote(env.sys, model, { app: 'web-tienda' }, 'qa', 'prod')).rejects.toThrow(/protegido/);
    const res = await promote(env.sys, model, { app: 'web-tienda' }, 'qa', 'prod', { yes: true });
    expect(res[0]).toMatchObject({ ref: 'web-tienda@prod', release: '20261213-140000-abcdef1', result: 'ok' });
    const prodCfg = path.join(env.sys.paths.currentLink({ app: 'web-tienda', env: 'prod' }), 'assets', 'config.json');
    expect(JSON.parse(await readFile(prodCfg, 'utf8'))).toEqual({ apiUrl: 'https://api.tienda.cl' });
    const qaCfg = path.join(env.sys.paths.currentLink({ app: 'web-tienda', env: 'qa' }), 'assets', 'config.json');
    expect(JSON.parse(await readFile(qaCfg, 'utf8'))).toEqual({ apiUrl: 'https://qa-api.tienda.cl' });
    expect((await readState(env.sys)).units['web-tienda-prod']!.releases!['20261213-140000-abcdef1']!.promoted_from).toBe('web-tienda@qa');
    expect(await isDir(env.sys.paths.releaseDir({ app: 'web-tienda', env: 'prod' }, '20261213-140000-abcdef1'))).toBe(true);
  });

  it('dos deploys simultáneos al mismo entorno no se pisan', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    const u = model.apps.get('web-tienda')!.units.find((x) => x.env === 'qa')!;
    const id = { app: 'web-tienda', env: 'qa' };
    for (const rel of ['20261213-100000-aaaaaaa', '20261213-100001-bbbbbbb']) {
      await extractPackage(await pkg(env, [{ name: 'index.html', body: rel }]), env.sys.paths.releaseDir(id, rel));
    }
    // Lo que importa es que el trabajo bajo el candado nunca se superpone (el orden de las
    // promesas después de soltarlo depende de la carga de la máquina).
    let inFlight = 0;
    let maxInFlight = 0;
    let checks = 0;
    env.runner.on('curl', async () => {
      inFlight++;
      checks++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 30));
      inFlight--;
      return { stdout: '200' };
    });
    const sys = { ...env.sys, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 20))) };
    const [a, b] = await Promise.all([
      activateRelease(sys, u, '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' } }),
      activateRelease(sys, u, '20261213-100001-bbbbbbb', { meta: { commit: 'bbbbbbb', created_at: '' } }),
    ]);
    expect([a.result, b.result]).toEqual(['ok', 'ok']);
    expect(checks).toBe(2);
    expect(maxInFlight).toBe(1);
    const st = (await readState(env.sys)).units['web-tienda-qa']!;
    expect(st.deploys!.length).toBe(2);
    expect(st.current).toBe(await currentRelease(env.sys, u));
  });
});
