import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { updateSource } from '../src/updates';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv | undefined;
let pkg: string | undefined;
afterEach(async () => {
  await env?.cleanup();
  if (pkg) await rm(pkg, { recursive: true, force: true });
  env = undefined;
  pkg = undefined;
});

const SERVER = (extra = '') => `schema_version: 1
server:
  name: vps
  admin_user: admin
  email: ops@example.com
  timezone: UTC
${extra}`;

describe('origen de las actualizaciones (D-106)', () => {
  it('sin updates.source usa el SOURCE del paquete; updates.source manda sobre él', async () => {
    env = await testEnv();
    pkg = await mkdtemp(path.join(tmpdir(), 'hangar-pkg-'));
    const sys = { ...env.sys, packageDir: pkg };
    await env.put('etc/hangar/server.yml', SERVER());
    let model = await loadConfig(sys.paths);
    expect(await updateSource(sys, model)).toBeUndefined();

    await writeFile(path.join(pkg, 'SOURCE'), 'github:otra-cuenta/hangar\n');
    expect(await updateSource(sys, model)).toEqual({ kind: 'github', repo: 'otra-cuenta/hangar' });

    await env.put('etc/hangar/server.yml', SERVER('updates:\n  source: github:VictorFaun/hangar\n'));
    model = await loadConfig(sys.paths);
    expect(await updateSource(sys, model)).toEqual({ kind: 'github', repo: 'VictorFaun/hangar' });
  });

  it('un SOURCE con otro formato se ignora', async () => {
    env = await testEnv();
    pkg = await mkdtemp(path.join(tmpdir(), 'hangar-pkg-'));
    await writeFile(path.join(pkg, 'SOURCE'), 'dir:/tmp/x\n');
    await env.put('etc/hangar/server.yml', SERVER());
    expect(await updateSource({ ...env.sys, packageDir: pkg }, await loadConfig(env.sys.paths))).toBeUndefined();
  });
});
