import { afterEach, describe, expect, it } from 'vitest';
import { audit } from '../src/audit';
import { loadConfig } from '../src/config/load';
import { auditQuery, backupList, deployHistory, systemInfo } from '../src/insights';
import { updateState } from '../src/state';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const SERVER = `schema_version: 1
server:
  name: vps1
  admin_user: ubuntu
  email: a@example.com
  timezone: UTC
`;

const API = `name: api-tienda
type: api
environments:
  prod:
    domain: api.tienda.cl
    database: tienda
  qa:
    domain: qa-api.tienda.cl
    database: tienda_qa
`;

async function setup(): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER);
  await t.put('etc/hangar/apps/api-tienda.yml', API);
  return t;
}

describe('lecturas para el panel', () => {
  it('deploys: historial del entorno desde state.json', async () => {
    env = await setup();
    await updateState(env.sys, (s) => {
      s.units['api-tienda-qa'] = {
        port: 3002,
        deploys: [{ release: '20261213-180000-abc1234', at: '2026-12-13T18:00:00Z', result: 'reverted', origin: 'ci', actor: 'deploy', message: 'healthcheck' }],
      };
    });
    const h = await deployHistory(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'qa' });
    expect(h.ref).toBe('api-tienda@qa');
    expect(h.deploys).toHaveLength(1);
    expect(h.deploys[0]!.result).toBe('reverted');
    const empty = await deployHistory(env.sys, await loadConfig(env.sys.paths), { app: 'api-tienda', env: 'prod' });
    expect(empty.deploys).toEqual([]);
  });

  it('backup list: archivos por tipo, del más nuevo al más viejo, y filtro por app', async () => {
    env = await setup();
    const { writeFile, mkdir } = await import('node:fs/promises');
    const put = async (dir: string, name: string, body: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(`${dir}/${name}`, body);
    };
    const p = env.sys.paths;
    await put(p.backupDailyDir({ app: 'api-tienda', env: 'prod' }), '20261212.sql.gz', 'x'.repeat(10));
    await put(p.backupWeeklyDir({ app: 'api-tienda', env: 'prod' }), '20261207.sql.gz', 'y');
    await put(p.snapshotsDir({ app: 'api-tienda', env: 'qa' }), 'pre-x.sql.gz', 'z');
    const model = await loadConfig(env.sys.paths);
    const all = await backupList(env.sys, model);
    const kinds = all.files.map((f) => `${f.ref}:${f.kind}`).sort();
    expect(kinds).toEqual(['api-tienda@prod:daily', 'api-tienda@prod:weekly', 'api-tienda@qa:snapshot']);
    expect(all.files.find((f) => f.kind === 'daily')!.size).toBe(10);
    await expect(backupList(env.sys, model, 'no-existe')).rejects.toThrow();
  });

  it('system: memoria, carga y versiones', async () => {
    env = await setup();
    await env.put('etc/os-release', 'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.3 LTS"\n');
    env.runner.on('nginx -v', async () => ({ stderr: 'nginx version: nginx/1.24.0 (Ubuntu)\n' }));
    const s = await systemInfo(env.sys);
    expect(s.versions.nginx).toBe('1.24.0');
    expect(s.versions.os).toBe('Ubuntu 24.04.3 LTS');
    expect(s.memory.percent).toBeGreaterThanOrEqual(0);
    expect(s.load).toHaveLength(3);
  });

  it('audit: filtros por app, usuario, comando y origen; lo más reciente primero', async () => {
    env = await setup();
    await audit(env.sys, 'deploy', { ref: 'api-tienda@qa' }, 'ok');
    await audit(env.sys, 'rollback', { ref: 'api-tienda@prod' }, 'ok');
    await audit(env.sys, 'apply', { app: 'landing' }, 'ok');
    expect((await auditQuery(env.sys)).map((e) => e.command)).toEqual(['apply', 'rollback', 'deploy']);
    expect((await auditQuery(env.sys, { app: 'api-tienda' })).map((e) => e.command)).toEqual(['rollback', 'deploy']);
    expect((await auditQuery(env.sys, { command: 'deploy' })).length).toBe(1);
    expect((await auditQuery(env.sys, { user: 'otro' })).length).toBe(0);
    expect((await auditQuery(env.sys, { origin: 'cli' })).length).toBe(3);
    expect(await auditQuery(env.sys, { app: '../x' })).toEqual([]);
    expect((await auditQuery(env.sys, { limit: 1 })).length).toBe(1);
  });
});
