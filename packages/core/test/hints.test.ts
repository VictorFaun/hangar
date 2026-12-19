import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deployWarnings, diagnosePort, hintFor, parseListeningPorts, readTail, satisfiesNodeRange, type DeployWarningInput } from '../src/hints';
import { testEnv, type TestEnv } from './helpers';

const dirs: string[] = [];
let env: TestEnv | undefined;
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  await env?.cleanup();
  env = undefined;
});

async function release(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'hangar-hints-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content);
  }
  return dir;
}

const pkg = (deps: Record<string, string>, extra: object = {}) => JSON.stringify({ dependencies: deps, ...extra });
const DB: DeployWarningInput = { database: true, envKeys: new Set() };

describe('mensajes de error conocidos', () => {
  it.each([
    ["Server requested authentication using caching_sha2_password, which needs the server's RSA public key.", 'allowPublicKeyRetrieval: true'],
    ['Error: Public Key Retrieval is not allowed', 'allowPublicKeyRetrieval: true'],
    ['ER_NOT_SUPPORTED_AUTH_MODE: Client does not support authentication protocol requested by server', 'Cámbialo por mysql2'],
    ['connect ECONNREFUSED ::1:3306', 'Node resuelve como ::1'],
    ['connect ECONNREFUSED 127.0.0.1:3306', 'systemctl status mysql'],
    ['getaddrinfo ENOTFOUND mysql', 'conectarse a "mysql"'],
    ["Access denied for user 'root'@'localhost' (using password: NO)", 'rechazó el usuario "root"'],
    ["Unknown database 'tienda_dev'", 'la base "tienda_dev" no existe'],
    ["Error: Cannot find module 'express'\nRequire stack:", 'falta el paquete express en producción'],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from /srv/x.js", 'falta el paquete dotenv'],
    ["Error: Cannot find module '/srv/hangar/apps/a/qa/current/dist/main.js'", 'no se encuentra el archivo'],
    ['Error [ERR_REQUIRE_ESM]: require() of ES Module node_modules/chalk/index.js', 'módulo ES'],
    ['Error: listen EADDRINUSE: address already in use :::3000', 'el puerto 3000 ya está en uso'],
  ])('%s', (text, expected) => {
    expect(hintFor(text)).toContain(expected);
  });

  it('sin coincidencias no hay ayuda', () => {
    expect(hintFor('TypeError: x is not a function')).toBeUndefined();
    expect(hintFor(undefined)).toBeUndefined();
  });

  it('readTail lee solo el final del archivo', async () => {
    const dir = await release({ 'error.log': `${'x'.repeat(5000)}FINAL` });
    expect(await readTail(path.join(dir, 'error.log'), 5)).toBe('FINAL');
    expect(await readTail(path.join(dir, 'no-existe.log'))).toBeUndefined();
  });
});

describe('puerto en el que escucha la app', () => {
  const SS = [
    'LISTEN 0      511        127.0.0.1:3000      0.0.0.0:*    users:(("node",pid=1234,fd=21))',
    'LISTEN 0      511             [::]:3000         [::]:*    users:(("node",pid=1234,fd=22))',
    'LISTEN 0      151        127.0.0.1:3306      0.0.0.0:*    users:(("mysqld",pid=812,fd=23))',
    'LISTEN 0      511        127.0.0.1:3002      0.0.0.0:*    users:(("node",pid=12345,fd=21))',
  ].join('\n');

  it('lee los puertos de un proceso en la salida de ss', () => {
    expect(parseListeningPorts(SS, 1234)).toEqual([3000]);
    expect(parseListeningPorts(SS, 12345)).toEqual([3002]);
    expect(parseListeningPorts(SS, 99)).toEqual([]);
  });

  it('explica si la app escucha en otro puerto, no abrió ninguno o está caída', async () => {
    env = await testEnv();
    await env.put('home/hangar-apps/.nvm/versions/node/v24.11.0/bin/pm2', '');
    await env.put('home/hangar-apps/.nvm/alias/default', '24\n');
    const jlist = (status: string) => JSON.stringify([{ name: 'api-tienda-qa', pid: 1234, pm2_env: { status, restart_time: 0 } }]);
    env.runner.on((c) => c.args.includes('jlist'), { stdout: jlist('online') });
    env.runner.on('ss', { stdout: SS });
    expect(await diagnosePort(env.sys, 'api-tienda-qa', 3002)).toBe('la app escucha en el puerto 3000 y no en 3002: debe usar process.env.PORT, que hangar le asigna');
    expect(await diagnosePort(env.sys, 'api-tienda-qa', 3000)).toBeUndefined();
    env.runner.on('ss', { stdout: '' });
    expect(await diagnosePort(env.sys, 'api-tienda-qa', 3002)).toContain('no abrió ningún puerto');
    env.runner.on((c) => c.args.includes('jlist'), { stdout: jlist('errored') });
    expect(await diagnosePort(env.sys, 'api-tienda-qa', 3002)).toContain('el proceso está errored en PM2');
    expect(await diagnosePort(env.sys, 'otro', 3002)).toBeUndefined();
  });
});

describe('rangos de engines.node', () => {
  it.each([
    ['v24.11.0', '>=20', true],
    ['v24.11.0', '>=25', false],
    ['v24.11.0', '^22', false],
    ['v24.11.0', '^24.2.0', true],
    ['v24.11.0', '22.x || 24.x', true],
    ['v24.11.0', '20 || 22', false],
    ['v24.11.0', '>= 18 < 23', false],
    ['v24.11.0', '>=18 <25', true],
    ['v24.11.0', '18 - 22', false],
    ['v24.11.0', '18 - 24', true],
    ['v24.11.0', '~24.11', true],
    ['v24.11.0', '~24.10', false],
    ['v24.11.0', '>22', true],
    ['v24.11.0', '>24', false],
    ['v24.11.0', '<=24', true],
    ['v24.11.0', '<24', false],
    ['v24.11.0', '*', true],
  ])('%s cumple "%s": %s', (version, range, expected) => {
    expect(satisfiesNodeRange(version, range)).toBe(expected);
  });

  it('un rango que no entiende no se evalúa', () => {
    expect(satisfiesNodeRange('v24.11.0', 'lts/*')).toBeUndefined();
  });
});

describe('avisos del deploy', () => {
  it('mysql2 sin allowPublicKeyRetrieval ni ssl', async () => {
    const sin = await release({ 'package.json': pkg({ mysql2: '^3' }), 'server.js': "require('mysql2').createPool({ host: process.env.DB_HOST, port: process.env.PORT })" });
    expect(await deployWarnings(sin, DB)).toEqual([expect.stringMatching(/^la app usa mysql2 .* allowPublicKeyRetrieval: true/)]);
    // Sin base en el entorno, no aplica.
    expect(await deployWarnings(sin, { ...DB, database: false })).toEqual([]);

    const con = await release({ 'package.json': pkg({ mysql2: '^3' }), 'src/db.ts': 'createPool({ host: process.env.DB_HOST, allowPublicKeyRetrieval: true })' });
    expect(await deployWarnings(con, DB)).toEqual([]);
    const tls = await release({ 'package.json': pkg({ mysql2: '^3' }), 'dist/main.js': 'createPool({ host: process.env.DB_HOST, ssl: { ca } })' });
    expect(await deployWarnings(tls, DB)).toEqual([]);
    // El código de node_modules no cuenta (mysql2 menciona la opción en su propio código).
    const soloDeps = await release({ 'package.json': pkg({ mysql2: '^3' }), 'server.js': 'process.env.DB_HOST', 'node_modules/mysql2/index.js': 'allowPublicKeyRetrieval' });
    expect(await deployWarnings(soloDeps, DB)).toHaveLength(1);
  });

  it('el paquete mysql (mysqljs) no funciona con MySQL 8', async () => {
    const dir = await release({ 'package.json': pkg({ mysql: '^2.18' }), 'server.js': 'process.env.DB_HOST' });
    expect(await deployWarnings(dir, DB)).toEqual([expect.stringContaining('la app usa el paquete mysql (mysqljs)')]);
  });

  it('variables de la base con otros nombres, salvo que el .env ya las defina', async () => {
    const dir = await release({ 'package.json': pkg({ mysql2: '^3' }), 'src/config.js': "const url = process.env.DATABASE_URL; const u = process.env['MYSQL_USER']; createPool({ ssl: {} })" });
    expect(await deployWarnings(dir, DB)).toEqual(['la app lee DATABASE_URL, MYSQL_USER, que hangar no define: el .env trae DB_HOST, DB_PORT, DB_NAME, DB_USER y DB_PASSWORD. Usa esas variables o agrega las tuyas con hangar vars set']);
    expect(await deployWarnings(dir, { ...DB, envKeys: new Set(['DATABASE_URL', 'MYSQL_USER']) })).toEqual([]);
  });

  it('puerto fijo sin process.env.PORT', async () => {
    const fijo = await release({ 'package.json': pkg({ express: '^5' }), 'src/main.js': 'app.listen(3000, () => {})' });
    expect(await deployWarnings(fijo, { ...DB, database: false })).toEqual([expect.stringContaining('puerto fijo (listen(3000))')]);
    const bien = await release({ 'package.json': pkg({ express: '^5' }), 'src/main.js': 'app.listen(process.env.PORT || 3000)' });
    expect(await deployWarnings(bien, { ...DB, database: false })).toEqual([]);
  });

  it('engines.node que no cumple la versión del entorno', async () => {
    const dir = await release({ 'package.json': pkg({}, { engines: { node: '>=25' } }), 'server.js': 'listen(process.env.PORT)' });
    expect(await deployWarnings(dir, { ...DB, database: false, nodeVersion: 'v24.11.0' })).toEqual(['package.json pide Node ">=25" y el entorno usa v24.11.0: ajusta node: en el registro de la app']);
    expect(await deployWarnings(dir, { ...DB, database: false, nodeVersion: 'v25.1.0' })).toEqual([]);
  });
});
