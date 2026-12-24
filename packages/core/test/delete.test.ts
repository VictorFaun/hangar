import { mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBackupStatus } from '../src/backups';
import { loadConfig } from '../src/config/load';
import { backupDelete, releaseDelete } from '../src/delete';
import { exists, isDir } from '../src/fsx';
import { readState, updateState } from '../src/state';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const prod = { app: 'api', env: 'prod' };
const qa = { app: 'api', env: 'qa' };

async function setup() {
  env = await testEnv();
  await env.put('etc/hangar/server.yml', 'schema_version: 1\nserver:\n  name: vps1\n  admin_user: ubuntu\n  email: a@example.com\n');
  await env.put('etc/hangar/apps/api.yml', 'name: api\ntype: api\nenvironments:\n  prod:\n    domain: api.tienda.cl\n  qa:\n    domain: qa.tienda.cl\n');
  return loadConfig(env.sys.paths);
}

describe('backup delete (D-124)', () => {
  it('en prod exige --confirm; borra solo ese archivo y el estado pasa al diario anterior, o a ninguno', async () => {
    const model = await setup();
    const p = env.sys.paths;
    const daily = p.backupDailyDir(prod);
    const [d1, d2] = ['20261215.sql.gz', '20261216.sql.gz'];
    for (const n of [d1, d2]) await env.put(path.relative(env.root, path.join(daily, n)), 'x');
    const weekly = path.join(p.backupWeeklyDir(prod), d2);
    await env.put(path.relative(env.root, weekly), 'x');
    await env.put('var/lib/hangar/backups.json', JSON.stringify({ units: { 'api-prod': { at: '2026-12-16T03:00:00Z', file: path.join(daily, d2) } } }));

    await expect(backupDelete(env.sys, model, prod, 'daily', d2, { yes: true })).rejects.toThrow(/--confirm api/);
    expect(await exists(path.join(daily, d2))).toBe(true);
    await backupDelete(env.sys, model, prod, 'daily', d2, { confirm: 'api' });
    expect(await exists(path.join(daily, d2))).toBe(false);
    expect(await exists(weekly)).toBe(true);
    expect((await readBackupStatus(env.sys)).units['api-prod']!.file).toBe(path.join(daily, d1));
    await backupDelete(env.sys, model, prod, 'daily', d1, { confirm: 'api' });
    expect((await readBackupStatus(env.sys)).units['api-prod']).toBeUndefined();
  });

  it('rechaza tipos y nombres inválidos, lo que no existe y lo que falta confirmar; --dry-run no borra', async () => {
    const model = await setup();
    const file = path.join(env.sys.paths.snapshotsDir(qa), 'manual-1.sql.gz');
    await env.put(path.relative(env.root, file), 'x');
    const yes = { yes: true };
    await expect(backupDelete(env.sys, model, qa, 'otro', 'manual-1.sql.gz', yes)).rejects.toThrow(/tipo de respaldo inválido/);
    for (const bad of ['../manual-1.sql.gz', '..', '-rf', '']) await expect(backupDelete(env.sys, model, qa, 'snapshot', bad, yes)).rejects.toThrow(/nombre de respaldo inválido/);
    await expect(backupDelete(env.sys, model, qa, 'daily', 'manual-1.sql.gz', yes)).rejects.toThrow(/no existe el respaldo/);
    await expect(backupDelete(env.sys, model, qa, 'snapshot', 'manual-1.sql.gz', {})).rejects.toThrow(/necesita confirmación/);
    env.sys.dryRun = true;
    await backupDelete(env.sys, model, qa, 'snapshot', 'manual-1.sql.gz', {});
    expect(await exists(file)).toBe(true);
    env.sys.dryRun = false;
    await backupDelete(env.sys, model, qa, 'snapshot', 'manual-1.sql.gz', yes);
    expect(await exists(file)).toBe(false);
  });
});

describe('release delete (D-124)', () => {
  const [r1, r2, r3] = ['20261213-100000-aaaaaaa', '20261213-110000-bbbbbbb', '20261213-120000-ccccccc'];

  it('borra una release guardada y la olvida en state.json; nunca la activa', async () => {
    const model = await setup();
    const p = env.sys.paths;
    for (const r of [r1, r2, r3]) await mkdir(p.releaseDir(qa, r), { recursive: true });
    await env.put(path.relative(env.root, path.join(p.releaseDir(qa, r2), 'index.js')), 'x');
    await symlink(p.releaseDir(qa, r3), p.currentLink(qa), 'junction');
    const meta = { commit: 'x', created_at: '2026-12-13T10:00:00Z' };
    await updateState(env.sys, (s) => {
      s.units['api-qa'] = { current: r3, previous: [r2, r1], releases: { [r1]: meta, [r2]: meta, [r3]: meta } };
    });
    await expect(releaseDelete(env.sys, model, qa, r3, { yes: true })).rejects.toThrow(/es la release activa/);
    await expect(releaseDelete(env.sys, model, qa, '../prod', { yes: true })).rejects.toThrow(/release inválida/);
    await expect(releaseDelete(env.sys, model, qa, '20261213-130000-ddddddd', { yes: true })).rejects.toThrow(/no existe la release/);
    await expect(releaseDelete(env.sys, model, qa, r2, {})).rejects.toThrow(/necesita confirmación/);
    expect(await releaseDelete(env.sys, model, qa, r2, { yes: true })).toEqual({ ref: 'api@qa', release: r2, remaining: 2 });
    expect(await isDir(p.releaseDir(qa, r2))).toBe(false);
    expect(await isDir(p.releaseDir(qa, r3))).toBe(true);
    const u = (await readState(env.sys)).units['api-qa']!;
    expect(u.previous).toEqual([r1]);
    expect(Object.keys(u.releases!)).toEqual([r1, r3]);
  });

  it('en prod exige el nombre de la app', async () => {
    const model = await setup();
    await mkdir(env.sys.paths.releaseDir(prod, r1), { recursive: true });
    await expect(releaseDelete(env.sys, model, prod, r1, { yes: true })).rejects.toThrow(/--confirm api/);
    await releaseDelete(env.sys, model, prod, r1, { confirm: 'api' });
    expect(await isDir(env.sys.paths.releaseDir(prod, r1))).toBe(false);
  });
});
