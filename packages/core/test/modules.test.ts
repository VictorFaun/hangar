import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { audited, readAudit, sanitizeArgs } from '../src/audit';
import { ensureCertificate } from '../src/certs';
import type { ServerConfig } from '../src/config/types';
import { checkDomains, dnsAdvice } from '../src/dns';
import { editorCommand } from '../src/editor';
import { LockedError } from '../src/errors';
import { withEnvLock } from '../src/lock';
import { dumpDatabase, ensureDatabase, sqlId, sqlString } from '../src/mysql';
import { detectEntry, renderEcosystem } from '../src/pm2';
import { allocatePort, emptyState, readState, updateState } from '../src/state';
import { fakeNet, testEnv, type TestEnv } from './helpers';
import type { ResolvedEnv } from '../src/config/types';

let env: TestEnv;
afterEach(async () => env?.cleanup());

describe('state', () => {
  it('asigna el primer puerto libre, lo conserva y respeta los fijos y los que están en escucha', () => {
    const s = emptyState();
    expect(allocatePort(s, 'a-prod', 'auto', [3001, 3005], new Set([3002]), new Set([3001]))).toBe(3003);
    expect(allocatePort(s, 'a-prod', 'auto', [3001, 3005], new Set([3002]), new Set())).toBe(3003);
    expect(allocatePort(s, 'b-prod', 'auto', [3001, 3005], new Set(), new Set())).toBe(3001);
    expect(() => allocatePort(s, 'c-prod', 3003, [3001, 3005], new Set(), new Set())).toThrow(/a-prod/);
  });

  it('updateState escribe de forma atómica y no escribe en --dry-run', async () => {
    env = await testEnv();
    await updateState(env.sys, (s) => {
      s.units.x = { port: 3001 };
    });
    expect((await readState(env.sys)).units.x!.port).toBe(3001);
    await updateState({ ...env.sys, dryRun: true }, (s) => {
      s.units.y = { port: 3002 };
    });
    expect((await readState(env.sys)).units.y).toBeUndefined();
  });
});

describe('audit', () => {
  it('oculta argumentos secretos y registra el resultado', async () => {
    env = await testEnv();
    expect(sanitizeArgs({ password: 'x', ref: 'a@b', token: 'y', n: undefined })).toEqual({ password: '***', ref: 'a@b', token: '***' });
    await audited(env.sys, 'apply', { ref: 'a@prod' }, async () => 1);
    await expect(audited(env.sys, 'pause', { ref: 'a@qa' }, async () => Promise.reject(new Error('falló')))).rejects.toThrow();
    const entries = await readAudit(env.sys);
    expect(entries.map((e) => [e.command, e.result, e.user, e.origin])).toEqual([
      ['apply', 'ok', 'tester', 'cli'],
      ['pause', 'error', 'tester', 'cli'],
    ]);
  });
});

describe('lock', () => {
  it('es reentrante en el mismo proceso y falla con LockedError si otro lo tiene', async () => {
    env = await testEnv();
    const inner = await withEnvLock(env.sys, 'a-prod', () => withEnvLock(env.sys, 'a-prod', async () => 'ok'));
    expect(inner).toBe('ok');
    const lockfile = (await import('proper-lockfile')).default;
    const file = path.join(env.sys.paths.locksDir, 'b-prod.lock');
    await withEnvLock(env.sys, 'b-prod', async () => undefined);
    const release = await lockfile.lock(file, { realpath: false });
    try {
      await expect(withEnvLock(env.sys, 'b-prod', async () => 'x', 0)).rejects.toBeInstanceOf(LockedError);
    } finally {
      await release();
    }
  });
});

describe('mysql', () => {
  it('cita identificadores y textos', () => {
    expect(sqlId('tienda_qa')).toBe('`tienda_qa`');
    expect(sqlString("a'b\\c")).toBe("'a\\'b\\\\c'");
  });

  it('crea base y usuarios con los permisos de la especificación, sin contraseñas en los argumentos', async () => {
    env = await testEnv();
    const r = await ensureDatabase(env.sys, 'tienda_qa', 'P'.repeat(32), 'M'.repeat(32));
    expect(r).toMatchObject({ createdDatabase: true, adopted: false });
    const exec = env.runner.calls.find((c) => String(c.opts.input).includes('CREATE DATABASE'))!;
    const sql = String(exec.opts.input);
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES, LOCK TABLES ON `tienda_qa`.* TO 'tienda_qa_app'@'localhost'");
    expect(sql).toContain("GRANT ALL PRIVILEGES ON `tienda_qa`.* TO 'tienda_qa_mig'@'127.0.0.1'");
    expect(exec.args.join(' ')).not.toContain('PPPP');
    const change = env.sys.changes.find((c) => c.action === 'sql')!;
    expect(change.detail).not.toContain('PPPP');
  });

  it('una base existente no se toca: solo se crean los usuarios', async () => {
    env = await testEnv();
    env.runner.on('mysql', (c) => (String(c.opts.input).includes('SCHEMA_NAME') ? { stdout: 'vieja\n' } : undefined));
    const r = await ensureDatabase(env.sys, 'vieja', 'a'.repeat(32), 'b'.repeat(32));
    expect(r.adopted).toBe(true);
    const sql = env.runner.calls.map((c) => String(c.opts.input)).join('\n');
    expect(sql).not.toContain('CREATE DATABASE');
    expect(sql).toContain("CREATE USER IF NOT EXISTS 'vieja_app'");
  });

  it('el dump usa un script fijo con los datos como argumentos', async () => {
    env = await testEnv();
    await dumpDatabase(env.sys, 'tienda', '/var/backups/x.sql.gz');
    const c = env.runner.calls[0]!;
    expect(c.file).toBe('bash');
    expect(c.args[1]).not.toContain('tienda');
    expect(c.args.slice(3)).toEqual(['/var/backups/x.sql.gz', '--protocol=socket', '-uroot', '--single-transaction', '--routines', '--triggers', '--set-gtid-purged=OFF', '--no-tablespaces', 'tienda']);
  });
});

describe('certs', () => {
  it('pide el certificado con webroot, cert-name y staging', async () => {
    env = await testEnv();
    const r = await ensureCertificate(env.sys, { certName: 'web-qa', domains: ['qa.a.cl', 'www.qa.a.cl'], email: 'a@b.cl', mode: 'letsencrypt-staging' });
    expect(r.action).toBe('issued');
    const cmd = env.runner.commands().find((c) => c.startsWith('certbot'))!;
    expect(cmd).toContain(`certonly --webroot -w ${env.sys.paths.acmeRoot} --cert-name web-qa -d qa.a.cl -d www.qa.a.cl`);
    expect(cmd).toContain('--staging');
  });

  it('reutiliza un certificado existente que cubre los dominios', async () => {
    env = await testEnv();
    await env.put('etc/letsencrypt/live/viejo/fullchain.pem', 'PEM');
    env.runner.on('openssl x509', { stdout: 'X509v3 Subject Alternative Name:\n    DNS:a.cl, DNS:www.a.cl\n' });
    const r = await ensureCertificate(env.sys, { certName: 'web-prod', domains: ['a.cl'], email: 'a@b.cl', mode: 'letsencrypt' });
    expect(r).toMatchObject({ certName: 'viejo', action: 'reused' });
    expect(env.runner.commands().some((c) => c.startsWith('certbot'))).toBe(false);
  });
});

describe('dns', () => {
  it('detecta dominios que no apuntan al servidor', async () => {
    env = await testEnv();
    const server = { server: { public_ip: '203.0.113.10' } } as unknown as ServerConfig;
    const sys = { ...env.sys, net: fakeNet({ resolveHost: async (h) => (h === 'ok.cl' ? ['203.0.113.10'] : ['198.51.100.1']) }) };
    const r = await checkDomains(sys, server, ['ok.cl', 'mal.cl']);
    expect(r.map((x) => x.ok)).toEqual([true, false]);
    expect(dnsAdvice(server, sys, r.filter((x) => !x.ok))).toContain('mal.cl → 198.51.100.1 (agrega un registro A hacia 203.0.113.10)');
  });
});

describe('pm2', () => {
  it('detecta el archivo de entrada', async () => {
    env = await testEnv();
    const dir = path.dirname(await env.put('rel/package.json', JSON.stringify({ scripts: { start: 'node --enable-source-maps dist/main.js' } })));
    expect(await detectEntry(dir)).toBe('dist/main.js');
    await env.put('rel/package.json', JSON.stringify({ main: '../fuera.js' }));
    await env.put('rel/server.js', '');
    expect(await detectEntry(dir)).toBe('server.js');
  });

  it('el ecosystem usa cluster con 2+ instancias y la carpeta current', async () => {
    env = await testEnv();
    const u = { ref: 'a@prod', app: 'a', env: 'prod', vhost: 'a-prod', instances: 2, memory_limit: '300M' } as ResolvedEnv;
    const text = renderEcosystem(env.sys, { unit: u, interpreter: '/n/node', script: 'index.js', env: { PORT: '3001' } });
    expect(text).toContain('"exec_mode": "cluster"');
    // Espera creciente entre reinicios (D-123): sin ella, PM2 deja la app detenida si MySQL tarda.
    expect(text).toContain('"exp_backoff_restart_delay": 100');
    expect(text).toContain(JSON.stringify(env.sys.paths.currentLink({ app: 'a', env: 'prod' })));
    expect(text).toContain('"PORT": "3001"');
  });
});

describe('editor', () => {
  it('usa VISUAL, EDITOR o nano, separando argumentos sin shell', () => {
    expect(editorCommand({ VISUAL: 'code -w' })).toEqual(['code', ['-w']]);
    expect(editorCommand({ EDITOR: 'vim' })).toEqual(['vim', []]);
    expect(editorCommand({})).toEqual(['nano', []]);
  });
});

