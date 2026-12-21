import { mkdir, readdir, readFile, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupRestoreAll, backupRun, dayStamp, readBackupStatus } from '../src/backups';
import { loadConfig } from '../src/config/load';
import { exists } from '../src/fsx';
import { updateState } from '../src/state';
import type { Sys } from '../src/sys';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const SERVER = (remote = true) => `schema_version: 1
server:
  name: vps1
  admin_user: ubuntu
  email: a@example.com
  timezone: UTC
certs:
  mode: self-signed
${remote ? 'backups:\n  remote: b2-cifrado:backups/vps1\n' : ''}`;

const API = `name: api-tienda
type: api
environments:
  prod:
    domain: api.tienda.cl
    database: tienda
    backups:
      keep_daily: 2
      keep_weekly: 1
  qa:
    domain: qa-api.tienda.cl
    database: tienda_qa
`;

const prod = { app: 'api-tienda', env: 'prod' };
const qa = { app: 'api-tienda', env: 'qa' };

/** mysqldump, age y tar simulados: crean los archivos que nombran sus argumentos. */
function fakeTools(t: TestEnv) {
  t.runner.on('bash -c', async (c) => {
    const script = c.args[1]!;
    if (script.includes('mysqldump')) {
      await fsWrite(c.args[3]!, `DUMP ${c.args.at(-1)}`);
      return {};
    }
    if (script.includes('tar -czf')) {
      await fsWrite(c.args[3]!, 'CERTS');
      return {};
    }
    if (script.includes('gunzip')) return {};
    if (script.includes('age -d') && script.includes('tar -xzf')) {
      await mkdir(path.join(c.args[5]!, 'letsencrypt', 'live', 'api-tienda-prod'), { recursive: true });
      return {};
    }
    if (script.includes('age -d')) return { stdout: `DESCIFRADO de ${path.basename(c.args[4]!)}\n` };
    return undefined;
  });
  t.runner.on('age -r', async (c) => {
    await fsWrite(c.args[c.args.indexOf('-o') + 1]!, 'CIFRADO');
    return {};
  });
}

async function setup(opts: { remote?: boolean; now?: Date } = {}): Promise<TestEnv> {
  const t = await testEnv(opts.now ? { now: opts.now } : {});
  await t.put('etc/hangar/server.yml', SERVER(opts.remote ?? true));
  await t.put('etc/hangar/apps/api-tienda.yml', API);
  await t.put('etc/hangar/secrets/backup.age.key', '# public key: age1abcdef\nAGE-SECRET-KEY-1XYZ\n');
  await t.put('etc/hangar/secrets/rclone.conf', '[b2-cifrado]\n');
  await t.put('srv/hangar/apps/api-tienda/prod/shared/.env', 'A=1\n');
  await t.put('etc/ssl/hangar/api-tienda-prod/fullchain.pem', 'PEM');
  await updateState(t.sys, (s) => {
    s.units['api-tienda-prod'] = { port: 3001, database: 'tienda' };
    s.units['api-tienda-qa'] = { port: 3002, database: 'tienda_qa' };
  });
  fakeTools(t);
  return t;
}

const at = (iso: string) => new Date(iso);

describe('backup run', () => {
  it('dump diario de los entornos con backups.daily, .env cifrado, certificados y copia externa', async () => {
    env = await setup({ now: at('2026-12-12T03:00:00Z') }); // sábado
    const r = await backupRun(env.sys, await loadConfig(env.sys.paths));
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    const p = env.sys.paths;
    expect(await readFile(path.join(p.backupDailyDir(prod), '20261212.sql.gz'), 'utf8')).toBe('DUMP tienda');
    // qa no es prod: backups.daily es false por defecto.
    expect(r.databases.find((d) => d.ref === 'api-tienda@qa')).toEqual({ ref: 'api-tienda@qa', skipped: 'backups.daily: false' });
    expect(r.envs).toHaveLength(1);
    expect(r.envs[0]).toMatch(/env[\\/]20261212T030000Z-daily\.env\.age$/);
    expect(r.certs).toMatch(/20261212-certs\.tar\.gz\.age$/);
    const syncs = env.runner.calls.filter((c) => c.file === 'rclone').map((c) => c.args.slice(0, 3).map((a) => a.replaceAll('\\', '/')));
    expect(syncs.map((s) => s[2])).toEqual(['b2-cifrado:backups/vps1/api-tienda/prod/daily', 'b2-cifrado:backups/vps1/api-tienda/prod/env', 'b2-cifrado:backups/vps1/_system/certs']);
    expect(syncs.every((s) => s[0] === 'sync')).toBe(true);
    const status = await readBackupStatus(env.sys);
    expect(status).toMatchObject({ ok: true, remote: { ok: true }, units: { 'api-tienda-prod': { file: expect.stringContaining('20261212.sql.gz') } } });
  });

  it('shared_dirs: un tar.gz diario de las carpetas junto al dump, también el domingo en weekly (D-117)', async () => {
    env = await setup({ now: at('2026-12-13T03:00:00Z') }); // domingo
    await env.put('etc/hangar/apps/api-tienda.yml', API.replace('type: api\n', 'type: api\nshared_dirs: [uploads, private_uploads]\n'));
    await env.put('srv/hangar/apps/api-tienda/prod/shared/uploads/a.jpg', 'x');
    const r = await backupRun(env.sys, await loadConfig(env.sys.paths));
    expect(r.errors).toEqual([]);
    // private_uploads no existe todavía: solo va uploads.
    expect(r.files).toEqual([{ ref: 'api-tienda@prod', file: expect.stringMatching(/daily[\\/]20261213\.files\.tar\.gz$/), dirs: ['uploads'] }]);
    const call = env.runner.calls.find((c) => c.file === 'bash' && c.args[2] === 'hangar-files')!;
    expect(call.args.slice(4).map((a) => a.replaceAll('\\', '/'))).toEqual([expect.stringMatching(/api-tienda\/prod\/shared$/), 'uploads']);
    expect(await exists(path.join(env.sys.paths.backupWeeklyDir(prod), '20261213.files.tar.gz'))).toBe(true);
    // qa no tiene backups.daily: tampoco archivos.
    expect(r.files.some((f) => f.ref === 'api-tienda@qa')).toBe(false);
  });

  it('idempotente en el mismo día; el domingo copia a weekly; retención por cantidad', async () => {
    env = await setup({ now: at('2026-12-10T03:00:00Z') });
    const p = env.sys.paths;
    const days = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
    let sys: Sys = env.sys;
    for (const d of days) {
      sys = { ...env.sys, now: () => at(`${d}T03:00:00Z`) };
      await backupRun(sys, await loadConfig(env.sys.paths));
    }
    const dumps = env.runner.calls.filter((c) => c.args[1]?.includes('mysqldump')).length;
    await backupRun(sys, await loadConfig(env.sys.paths));
    expect(env.runner.calls.filter((c) => c.args[1]?.includes('mysqldump')).length).toBe(dumps);
    expect((await readdir(p.backupDailyDir(prod))).sort()).toEqual(['20261212.sql.gz', '20261213.sql.gz']);
    expect(await readdir(p.backupWeeklyDir(prod))).toEqual(['20261213.sql.gz']);
    // Certificados: uno por semana.
    expect((await readdir(path.join(p.systemBackupsDir, 'certs'))).length).toBe(1);
  });

  it('un error queda en el resultado y en backups.json para doctor; sin remoto no hay copia externa', async () => {
    env = await setup({ remote: false });
    env.runner.on((c) => Boolean(c.args[1]?.includes('mysqldump')), { exitCode: 2, stderr: 'Access denied' });
    const r = await backupRun(env.sys, await loadConfig(env.sys.paths));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain('api-tienda@prod: mysqldump de tienda falló: Access denied');
    expect(r.remote).toEqual({ ok: false, skipped: 'server.yml no tiene backups.remote' });
    expect(env.runner.calls.some((c) => c.file === 'rclone')).toBe(false);
    expect((await readBackupStatus(env.sys)).ok).toBe(false);
  });

  it('--dry-run no escribe nada', async () => {
    env = await setup();
    const dry = { ...env.sys, dryRun: true, changes: [] };
    await backupRun(dry, await loadConfig(env.sys.paths));
    expect(await exists(env.sys.paths.backupDailyDir(prod))).toBe(false);
    expect(await exists(env.sys.paths.backupStatusFile)).toBe(false);
    expect(dry.changes.length).toBeGreaterThan(0);
  });

  it('dayStamp usa UTC', () => {
    expect(dayStamp(new Date('2026-12-13T23:30:00-03:00'))).toBe('20261214');
  });
});

describe('backup restore --all', () => {
  async function remoteDownload(t: TestEnv) {
    t.runner.on('rclone copy', async () => {
      const p = t.sys.paths;
      for (const [dir, name] of [
        [p.backupDailyDir(prod), '20261212.sql.gz'],
        [p.backupDailyDir(prod), '20261213.sql.gz'],
        [p.envBackupsDir(prod), '20261213T030000Z-daily.env.age'],
        [p.envBackupsDir(qa), '20261213T030000Z-daily.env.age'],
        [path.join(p.systemBackupsDir, 'certs'), '20261213-certs.tar.gz.age'],
      ] as const) {
        await mkdir(dir, { recursive: true });
        await fsWrite(path.join(dir, name), 'x');
      }
      return {};
    });
  }

  it('exige confirmación, rclone.conf y la clave age', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    await expect(backupRestoreAll(env.sys, model)).rejects.toThrow(/--yes/);
    await env.put('etc/hangar/secrets/rclone.conf', '');
    const { rm } = await import('node:fs/promises');
    await rm(env.sys.paths.secretFile('backup.age.key'));
    await expect(backupRestoreAll(env.sys, model, { yes: true })).rejects.toThrow(/clave age original/);
  });

  it('baja la copia, restaura la base más nueva, los .env que faltan y los certificados', async () => {
    env = await setup();
    await remoteDownload(env);
    env.runner.on('mysql', (c) => {
      const sql = String(c.opts.input ?? '');
      if (sql.includes('SCHEMA_NAME')) return { stdout: '' };
      return {};
    });
    const r = await backupRestoreAll(env.sys, await loadConfig(env.sys.paths), { yes: true });
    expect(r.databases.map((d) => [d.ref, d.from ? path.basename(d.from) : d.skipped])).toEqual([
      ['api-tienda@prod', '20261213.sql.gz'],
      ['api-tienda@qa', 'sin backups'],
    ]);
    // prod ya tenía .env: no se pisa. qa se recupera.
    expect(r.envs.map((e) => [e.ref, e.skipped ?? 'ok'])).toEqual([
      ['api-tienda@prod', 'ya existe el .env'],
      ['api-tienda@qa', 'ok'],
    ]);
    expect(await readFile(env.sys.paths.envFile(qa), 'utf8')).toBe('DESCIFRADO de 20261213T030000Z-daily.env.age\n');
    expect(r.certs?.from).toMatch(/20261213-certs\.tar\.gz\.age$/);
    expect(env.runner.commands().some((c) => c.includes('CREATE DATABASE') || c.startsWith('mysql'))).toBe(true);
    expect(env.runner.calls.find((c) => c.file === 'mysql' && String(c.opts.input).includes('CREATE DATABASE IF NOT EXISTS `tienda`'))).toBeTruthy();
    expect(r.next[0]).toBe('hangar apply --all --yes');
  });

  it('nunca pisa una base con tablas', async () => {
    env = await setup();
    await remoteDownload(env);
    env.runner.on('mysql', (c) => {
      const sql = String(c.opts.input ?? '');
      if (sql.includes('SCHEMA_NAME')) return { stdout: 'tienda\n' };
      if (sql.includes('information_schema.TABLES')) return { stdout: '3\n' };
      return {};
    });
    const r = await backupRestoreAll(env.sys, await loadConfig(env.sys.paths), { yes: true });
    expect(r.databases[0]).toEqual({ ref: 'api-tienda@prod', skipped: 'la base tienda ya tiene tablas' });
    expect(env.runner.calls.some((c) => c.args[1]?.includes('gunzip'))).toBe(false);
  });
});
