import { mkdir, readdir, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { dbClone, dbReset, dbRestore, migrate, migrateStatus, scheduledResets } from '../src/data/db';
import { durationMs, migrationHook, parseStatusOutput, pruneSnapshots } from '../src/data/migrations';
import { activateRelease, currentRelease } from '../src/deploy/release';
import { GateExit, RevertedError } from '../src/errors';
import { apply } from '../src/provision/apply';
import { readState } from '../src/state';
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

const API = `name: api
type: api
repo: o/api
healthcheck: /health
migrations:
  tool: sql
data:
  sanitize: npm run sanitize
  seed: npm run seed
environments:
  prod:
    domain: api.a.cl
    database: tienda
  qa:
    domain: qa-api.a.cl
    database: tienda_qa
  demo:
    domain: demo-api.a.cl
    database: tienda_demo
    reset: daily
    migrations:
      auto: false
`;

interface FakeDb {
  dbs: Map<string, Map<string, string>>;
  statements: string[];
  failOn?: string;
}

/** MySQL simulado: bases con su tabla _hangar_migrations y registro de sentencias. */
function fakeMysql(t: TestEnv): FakeDb {
  const state: FakeDb = { dbs: new Map(), statements: [] };
  t.runner.on('mysql', (c) => {
    const sql = String(c.opts.input ?? '');
    const db = c.args[c.args.length - 1]!;
    state.statements.push(`${db}: ${sql.trim()}`);
    const schema = /SCHEMA_NAME = '([^']+)'/.exec(sql);
    if (schema) return { stdout: state.dbs.has(schema[1]!) ? `${schema[1]}\n` : '' };
    if (/WHERE User IN/.test(sql)) return { stdout: '' };
    for (const m of sql.matchAll(/DROP DATABASE IF EXISTS `([^`]+)`/g)) state.dbs.delete(m[1]!);
    for (const m of sql.matchAll(/CREATE DATABASE (?:IF NOT EXISTS )?`([^`]+)`/g)) if (!state.dbs.has(m[1]!)) state.dbs.set(m[1]!, new Map());
    if (state.failOn && sql.includes(state.failOn)) return { exitCode: 1, stderr: 'ERROR 1064 (42000): You have an error in your SQL syntax' };
    const ins = /INSERT INTO _hangar_migrations \(name, checksum, applied_at\) VALUES \('([^']+)', '([^']+)'/.exec(sql);
    if (ins) state.dbs.get(db)?.set(ins[1]!, ins[2]!);
    if (/SELECT name, checksum, applied_at FROM _hangar_migrations/.test(sql)) {
      return { stdout: [...(state.dbs.get(db) ?? new Map()).entries()].map(([n, s]) => `${n}\t${s}\t2026-12-13 00:00:00`).join('\n') };
    }
    return {};
  });
  return state;
}

async function setup(): Promise<{ t: TestEnv; db: FakeDb }> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER);
  await t.put('etc/hangar/apps/api.yml', API);
  await t.put('home/hangar-apps/.nvm/versions/node/v24.11.0/bin/node', '');
  await t.put('home/hangar-apps/.nvm/alias/default', '24\n');
  await t.put('etc/nginx/sites-enabled/.keep', '');
  const db = fakeMysql(t);
  t.runner.on('openssl req', async (c) => {
    for (const flag of ['-keyout', '-out']) {
      const file = c.args[c.args.indexOf(flag) + 1]!;
      await mkdir(path.dirname(file), { recursive: true });
      await fsWrite(file, 'PEM');
    }
    return {};
  });
  // mysqldump simulado: deja un archivo
  t.runner.on((c) => c.file === 'bash' && c.args[2] === 'hangar-dump', async (c) => {
    await mkdir(path.dirname(c.args[3]!), { recursive: true });
    await fsWrite(c.args[3]!, 'dump');
    return {};
  });
  await apply(t.sys, await loadConfig(t.sys.paths), { app: 'api' });
  return { t, db };
}

async function release(t: TestEnv, envName: string, name: string, migrations: Record<string, string>): Promise<string> {
  const dir = t.sys.paths.releaseDir({ app: 'api', env: envName }, name);
  await t.put(path.relative(t.root, path.join(dir, 'server.js')), '');
  for (const [file, sql] of Object.entries(migrations)) await t.put(path.relative(t.root, path.join(dir, 'migrations', file)), sql);
  return dir;
}

const unit = async (t: TestEnv, envName: string) => (await loadConfig(t.sys.paths)).apps.get('api')!.units.find((u) => u.env === envName)!;

describe('migraciones', () => {
  it('durationMs', () => {
    expect(durationMs('300s')).toBe(300_000);
    expect(durationMs('5m')).toBe(300_000);
    expect(durationMs('90')).toBe(90_000);
  });

  it('el deploy aplica las pendientes con snapshot previo, con el usuario de migraciones, y las registra', async () => {
    const { t, db } = await setup();
    env = t;
    await release(t, 'qa', '20261213-100000-aaaaaaa', { '001-a.sql': 'CREATE TABLE a (id INT);', '002-b.sql': 'CREATE TABLE b (id INT);' });
    const u = await unit(t, 'qa');
    await activateRelease(t.sys, u, '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' }, beforeActivate: migrationHook(t.sys) });
    expect([...db.dbs.get('tienda_qa')!.keys()]).toEqual(['001-a.sql', '002-b.sql']);
    const snaps = await readdir(t.sys.paths.snapshotsDir({ app: 'api', env: 'qa' }));
    expect(snaps).toEqual(['pre-20261213-100000-aaaaaaa.sql.gz']);
    // Usa el archivo de credenciales (usuario _mig), no root por socket.
    const migCall = t.runner.calls.find((c) => c.file === 'mysql' && String(c.opts.input).includes('CREATE TABLE a'))!;
    expect(migCall.args[0]).toMatch(/^--defaults-extra-file=/);
    // Segundo deploy sin migraciones nuevas: sin snapshot.
    await release(t, 'qa', '20261213-110000-bbbbbbb', { '001-a.sql': 'CREATE TABLE a (id INT);', '002-b.sql': 'CREATE TABLE b (id INT);' });
    await activateRelease(t.sys, u, '20261213-110000-bbbbbbb', { meta: { commit: 'bbbbbbb', created_at: '' }, beforeActivate: migrationHook(t.sys) });
    expect(await readdir(t.sys.paths.snapshotsDir({ app: 'api', env: 'qa' }))).toHaveLength(1);
  });

  it('una migración fallida deja la versión activa y avisa con el comando de restauración', async () => {
    const { t, db } = await setup();
    env = t;
    const u = await unit(t, 'qa');
    await release(t, 'qa', '20261213-100000-aaaaaaa', { '001-a.sql': 'CREATE TABLE a (id INT);' });
    await activateRelease(t.sys, u, '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' }, beforeActivate: migrationHook(t.sys) });
    await release(t, 'qa', '20261213-110000-bbbbbbb', { '001-a.sql': 'CREATE TABLE a (id INT);', '002-rota.sql': 'CREATE TABLE rota (' });
    db.failOn = 'CREATE TABLE rota';
    const err = await activateRelease(t.sys, u, '20261213-110000-bbbbbbb', { meta: { commit: 'bbbbbbb', created_at: '' }, beforeActivate: migrationHook(t.sys) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RevertedError);
    expect((err as RevertedError).gateCode).toBe(GateExit.MIGRATION_FAILED);
    expect((err as Error).message).toContain('hangar db restore api@qa --snapshot pre-20261213-110000-bbbbbbb.sql.gz');
    expect(await currentRelease(t.sys, u)).toBe('20261213-100000-aaaaaaa');
    expect((await readState(t.sys)).units['api-qa']!.last_deploy!.result).toBe('migration_failed');
  });

  it('rechaza una migración aplicada cuyo contenido cambió', async () => {
    const { t } = await setup();
    env = t;
    const u = await unit(t, 'qa');
    await release(t, 'qa', '20261213-100000-aaaaaaa', { '001-a.sql': 'CREATE TABLE a (id INT);' });
    await activateRelease(t.sys, u, '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' }, beforeActivate: migrationHook(t.sys) });
    await release(t, 'qa', '20261213-110000-bbbbbbb', { '001-a.sql': 'CREATE TABLE a (id BIGINT);' });
    await expect(activateRelease(t.sys, u, '20261213-110000-bbbbbbb', { meta: { commit: 'bbbbbbb', created_at: '' }, beforeActivate: migrationHook(t.sys) })).rejects.toThrow(/su contenido cambió/);
  });

  it('con auto: false el deploy espera; hangar migrate aplica y activa', async () => {
    const { t, db } = await setup();
    env = t;
    const u = await unit(t, 'demo');
    await release(t, 'demo', '20261213-100000-aaaaaaa', { '001-a.sql': 'CREATE TABLE a (id INT);' });
    await expect(activateRelease(t.sys, u, '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' }, beforeActivate: migrationHook(t.sys) })).rejects.toThrow(/auto: false/);
    expect(await currentRelease(t.sys, u)).toBeUndefined();
    const model = await loadConfig(t.sys.paths);
    const st = await migrateStatus(t.sys, model, { app: 'api', env: 'demo' });
    expect(st).toMatchObject({ pending: ['001-a.sql'], release: '20261213-100000-aaaaaaa', active: false });
    const r = await migrate(t.sys, model, { app: 'api', env: 'demo' });
    expect(r).toMatchObject({ ran: ['001-a.sql'], activated: true });
    expect(db.dbs.get('tienda_demo')!.has('001-a.sql')).toBe(true);
    expect(await currentRelease(t.sys, u)).toBe('20261213-100000-aaaaaaa');
  });

  it('conserva los últimos 5 snapshots de cada tipo', async () => {
    const { t } = await setup();
    env = t;
    const dir = t.sys.paths.snapshotsDir({ app: 'api', env: 'qa' });
    for (let i = 0; i < 7; i++) await t.put(path.relative(t.root, path.join(dir, `pre-2026121${i}-000000-aaaaaaa.sql.gz`)), '');
    await t.put(path.relative(t.root, path.join(dir, 'manual-20261201-000000.sql.gz')), '');
    const removed = await pruneSnapshots(t.sys, await unit(t, 'qa'), 'pre');
    expect(removed).toEqual(['pre-20261211-000000-aaaaaaa.sql.gz', 'pre-20261210-000000-aaaaaaa.sql.gz']);
    expect(await readdir(dir)).toContain('manual-20261201-000000.sql.gz');
  });
});

describe('datos entre entornos', () => {
  it('clone desde prod exige anonimizar, confirma destinos y corre data.sanitize con el usuario de migraciones', async () => {
    const { t, db } = await setup();
    env = t;
    db.dbs.set('tienda', new Map());
    await release(t, 'qa', '20261213-100000-aaaaaaa', {});
    await activateRelease(t.sys, await unit(t, 'qa'), '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' } });
    const model = await loadConfig(t.sys.paths);
    await expect(dbClone(t.sys, model, { app: 'api' }, 'prod', 'qa', {})).rejects.toThrow(/--yes/);
    await expect(dbClone(t.sys, model, { app: 'api' }, 'qa', 'prod', { yes: true })).rejects.toThrow(/--confirm api/);
    const r = await dbClone(t.sys, model, { app: 'api' }, 'prod', 'qa', { yes: true });
    expect(r).toEqual([{ from: 'api@prod', to: 'api@qa', sanitized: true }]);
    const sanitize = t.runner.calls.find((c) => c.file === 'bash' && c.args[1] === 'npm run sanitize')!;
    expect(sanitize.opts.env!.DB_USER).toBe('tienda_qa_mig');
    expect(String(sanitize.opts.cwd)).toContain('20261213-100000-aaaaaaa');
  });

  it('si la anonimización falla, la base destino queda vacía', async () => {
    const { t, db } = await setup();
    env = t;
    db.dbs.set('tienda', new Map());
    await release(t, 'qa', '20261213-100000-aaaaaaa', {});
    await activateRelease(t.sys, await unit(t, 'qa'), '20261213-100000-aaaaaaa', { meta: { commit: 'aaaaaaa', created_at: '' } });
    t.runner.on((c) => c.file === 'bash' && c.args[1] === 'npm run sanitize', { exitCode: 1, stderr: 'falló' });
    const before = db.statements.length;
    await expect(dbClone(t.sys, await loadConfig(t.sys.paths), { app: 'api' }, 'prod', 'qa', { yes: true })).rejects.toThrow(/se vació/);
    const after = db.statements.slice(before).filter((s) => s.includes('DROP DATABASE IF EXISTS `tienda_qa`'));
    expect(after.length).toBe(2);
  });

  it('reset vacía, migra y carga los datos de ejemplo; el programado toma solo entornos con reset', async () => {
    const { t, db } = await setup();
    env = t;
    const u = await unit(t, 'demo');
    await release(t, 'demo', '20261213-100000-aaaaaaa', { '001-a.sql': 'CREATE TABLE a (id INT);' });
    await migrate(t.sys, await loadConfig(t.sys.paths), { app: 'api', env: 'demo' });
    db.dbs.get('tienda_demo')!.set('x', 'y');
    const model = await loadConfig(t.sys.paths);
    await expect(dbReset(t.sys, model, { app: 'api', env: 'prod' }, { yes: true })).rejects.toThrow(/protegido/);
    const results = await scheduledResets(t.sys, model);
    expect(results).toEqual([{ ref: 'api@demo', ok: true }]);
    expect([...db.dbs.get('tienda_demo')!.keys()]).toEqual(['001-a.sql']);
    expect(t.runner.calls.some((c) => c.file === 'bash' && c.args[1] === 'npm run seed')).toBe(true);
    expect(await currentRelease(t.sys, u)).toBe('20261213-100000-aaaaaaa');
  });

  it('restore toma una copia de seguridad antes y exige doble confirmación en protegidos', async () => {
    const { t } = await setup();
    env = t;
    const snap = path.join(t.sys.paths.snapshotsDir({ app: 'api', env: 'prod' }), 'manual-20261201-000000.sql.gz');
    await t.put(path.relative(t.root, snap), 'x');
    const model = await loadConfig(t.sys.paths);
    await expect(dbRestore(t.sys, model, { app: 'api', env: 'prod' }, 'manual-20261201-000000.sql.gz', { yes: true })).rejects.toThrow(/--confirm api/);
    await expect(dbRestore(t.sys, model, { app: 'api', env: 'prod' }, '../../etc/passwd', { yes: true, confirm: 'api' })).rejects.toThrow(/inválido/);
    // El panel manda solo --confirm <app>, sin --yes.
    const r = await dbRestore(t.sys, model, { app: 'api', env: 'prod' }, 'manual-20261201-000000.sql.gz', { confirm: 'api' });
    expect(path.basename(r.safety)).toMatch(/^pre-restore-/);
    expect(t.runner.calls.some((c) => c.file === 'bash' && c.args[2] === 'hangar-restore' && c.args[3] === snap)).toBe(true);
  });
});

describe('status_command (D-126)', () => {
  const OUT = [
    '> mi-club-api@1.0.0 db:migrate:status',
    '> node database/migrateStatus.js',
    '',
    'Pendientes: 1',
    '  - 103_nueva.sql',
    'Aplicadas: 2',
    '  - 102_club_timezone_utc.sql (2026-12-24 13:57)',
    '  - 093_member_form_revisions.js (2026-12-22 01:44)',
  ].join('\n');

  it('lee las listas en el formato de Hangar, de la más antigua a la más nueva', () => {
    expect(parseStatusOutput(OUT)).toEqual({
      pending: ['103_nueva.sql'],
      applied: [
        { name: '093_member_form_revisions.js', applied_at: '2026-12-22 01:44' },
        { name: '102_club_timezone_utc.sql', applied_at: '2026-12-24 13:57' },
      ],
    });
    expect(parseStatusOutput('Pendientes: 0\r\nAplicadas: 0\r\n')).toEqual({ pending: [], applied: [] });
    // Una fecha que no se entiende se omite: el panel no debe fallar al mostrarla.
    expect(parseStatusOutput('Pending: 0\nApplied: 1\n- a.sql (2026-99-99 10:00)')).toEqual({ pending: [], applied: [{ name: 'a.sql' }] });
  });

  it('otro formato o cuentas que no cuadran: no se adivina', () => {
    expect(parseStatusOutput('up   20260101-crear.js')).toBeUndefined();
    expect(parseStatusOutput('Pendientes: 0')).toBeUndefined();
    expect(parseStatusOutput(OUT.replace('Aplicadas: 2', 'Aplicadas: 3'))).toBeUndefined();
  });

  it('migrate --status usa las listas o el texto sin el encabezado de npm; auto: false siempre espera', async () => {
    const { t } = await setup();
    env = t;
    await t.put('etc/hangar/apps/api.yml', API.replace('  tool: sql', '  tool: command\n  command: npm run db:migrate\n  status_command: npm run db:migrate:status'));
    const model = await loadConfig(t.sys.paths);
    const dir = await release(t, 'demo', '20261224-100000-aaaaaaa', {});
    let stdout = OUT;
    t.runner.on((c) => c.file === 'bash' && c.args[1] === 'npm run db:migrate:status', () => ({ stdout }));
    const ref = { app: 'api', env: 'demo' };
    const s = await migrateStatus(t.sys, model, ref);
    expect(s).toMatchObject({ tool: 'command', pending: ['103_nueva.sql'] });
    expect(s.unknown).toBeUndefined();
    const u = model.apps.get('api')!.units.find((e) => e.env === 'demo')!;
    await expect(migrationHook(t.sys)(u, dir)).rejects.toThrow(/103_nueva/);
    stdout = 'Pendientes: 0\nAplicadas: 0';
    await expect(migrationHook(t.sys)(u, dir)).rejects.toThrow(/puede tener migraciones/);
    stdout = '\n> api@1.0.0 x\n> node x.js\n\nup 001\ndown 002';
    expect(await migrateStatus(t.sys, model, ref)).toMatchObject({ unknown: true, output: 'up 001\ndown 002' });
  });
});
