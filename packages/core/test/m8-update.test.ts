import { mkdir, mkdtemp, readFile, rm, writeFile as fsWrite } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, describe, expect, it } from 'vitest';
import { exampleMigration } from '../../../migrations/900-ejemplo-puertos';
import { loadConfig } from '../src/config/load';
import { migrateConfigFiles, migrateYamlText, pendingConfigMigrations } from '../src/confmigrate';
import { readDoctorMemory } from '../src/doctor';
import type { FakeCall } from '../src/exec';
import { exists, readLink, symlinkAtomic } from '../src/fsx';
import { configPush, configRestore, INFRA_REPO } from '../src/infra';
import { listModules, setModule } from '../src/modules';
import { panelUpdateBlock, readToolState, selfRollback, selfUpdate, startBackgroundUpdate, updateLookup, updateNotice, upgradeApply, versionInfo } from '../src/selfupdate';
import { readState, updateState } from '../src/state';
import {
  changelogBetween,
  fetchPackage,
  listVersions,
  normalizeVersion,
  parseSource,
  parseSums,
  sha256File,
  unpackPackage,
} from '../src/updates';
import { fakeNet, REPO_ROOT, testEnv, type TestEnv } from './helpers';

let env: TestEnv;
const extra: string[] = [];
afterEach(async () => {
  await env?.cleanup();
  for (const d of extra.splice(0)) await rm(d, { recursive: true, force: true });
});

const SERVER = (more = '') => `schema_version: 1
# Comentario del usuario: se conserva
server:
  name: vps1   # nombre corto
  admin_user: ubuntu
  email: a@example.com
  timezone: UTC
certs:
  mode: self-signed
${more}`;

const API = `name: api-tienda
type: api
environments:
  prod:
    domain: api.tienda.cl
`;

/** Carpeta de paquetes fuera del temporal del sistema, en la misma unidad que el repo (dir:/ruta en Windows). */
async function releasesDir(): Promise<{ dir: string; source: string }> {
  const base = path.join(REPO_ROOT, 'node_modules', '.cache');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(path.join(base, 'hangar-rel-'));
  extra.push(dir);
  const source = process.platform === 'win32' ? `dir:${dir.slice(2).replaceAll('\\', '/')}` : `dir:${dir}`;
  return { dir, source };
}

/** Arma hangar-<v>.tar.gz (con VERSION y CHANGELOG) y su SHA256SUMS. */
async function makePackage(dir: string, version: string, opts: { claims?: string } = {}): Promise<void> {
  const stage = await mkdtemp(path.join(dir, 'stage-'));
  const root = path.join(stage, `hangar-${version}`);
  await mkdir(path.join(root, 'bin'), { recursive: true });
  await fsWrite(path.join(root, 'VERSION'), `${opts.claims ?? version}\n`);
  await fsWrite(path.join(root, 'CHANGELOG.md'), `# Cambios\n\n## ${version}\n- Novedad de ${version}\n\n## 0.1.0\n- Primera\n`);
  await fsWrite(path.join(root, 'bin', 'hangar'), '#!/bin/sh\n');
  const file = path.join(dir, `hangar-${version}.tar.gz`);
  await tar.create({ gzip: true, cwd: stage, file, portable: true }, [`hangar-${version}`]);
  await rm(stage, { recursive: true, force: true });
  const sums = path.join(dir, 'SHA256SUMS');
  const prev = await readFile(sums, 'utf8').catch(() => '');
  await fsWrite(sums, `${prev}${await sha256File(file)}  hangar-${version}.tar.gz\n`);
}

describe('updates', () => {
  it('parseSource, normalizeVersion, parseSums y changelogBetween', () => {
    expect(parseSource('github:the-difference/hangar')).toEqual({ kind: 'github', repo: 'the-difference/hangar' });
    expect(parseSource('dir:/srv/releases')).toEqual({ kind: 'dir', dir: '/srv/releases' });
    expect(parseSource(undefined)).toBeUndefined();
    expect(() => parseSource('http://x')).toThrow(/updates.source inválido/);
    expect(() => parseSource('github:a/b;rm')).toThrow();
    expect(normalizeVersion('v1.2.3')).toBe('1.2.3');
    expect(() => normalizeVersion('1.2')).toThrow(/versión inválida/);
    const h = 'a'.repeat(64);
    expect(parseSums(`${h}  hangar-1.0.0.tar.gz\n${h} *otro\nbasura\n`)).toEqual(new Map([['hangar-1.0.0.tar.gz', h], ['otro', h]]));
    const log = '# Cambios\n\n## 1.2.0\n- c\n\n## 1.1.0\n- b\n\n## 1.0.0\n- a\n';
    expect(changelogBetween(log, '1.0.0', '1.2.0')).toBe('## 1.2.0\n- c\n\n## 1.1.0\n- b');
  });

  it('lista versiones de una carpeta y de GitHub (sin borradores ni prereleases)', async () => {
    env = await testEnv();
    const { dir } = await releasesDir();
    for (const n of ['hangar-1.0.0.tar.gz', 'hangar-1.2.0.tar.gz', 'hangar-1.3.0-rc.1.tar.gz', 'otro.tar.gz']) await fsWrite(path.join(dir, n), '');
    expect(await listVersions(env.sys, { kind: 'dir', dir })).toEqual(['1.2.0', '1.0.0']);
    expect(await listVersions(env.sys, { kind: 'dir', dir }, { pre: true })).toEqual(['1.3.0-rc.1', '1.2.0', '1.0.0']);
    const sys = {
      ...env.sys,
      net: fakeNet({
        fetch: (async () =>
          Response.json([
            { tag_name: 'v2.0.0', draft: true, prerelease: false, assets: [] },
            { tag_name: 'v1.5.0', draft: false, prerelease: false, assets: [] },
            { tag_name: 'v1.6.0-beta.1', draft: false, prerelease: true, assets: [] },
          ])) as typeof fetch,
      }),
    };
    expect(await listVersions(sys, { kind: 'github', repo: 'the-difference/hangar' })).toEqual(['1.5.0']);
  });

  it('verifica el checksum y la versión que declara el paquete', async () => {
    env = await testEnv();
    const { dir } = await releasesDir();
    await makePackage(dir, '1.1.0');
    const work = await mkdtemp(path.join(dir, 'work-'));
    const pkg = await fetchPackage(env.sys, { kind: 'dir', dir }, '1.1.0', work);
    const root = await unpackPackage(env.sys, pkg, '1.1.0', work);
    expect(await readFile(path.join(root, 'VERSION'), 'utf8')).toBe('1.1.0\n');

    // Paquete alterado: el checksum no coincide y no se deja el archivo.
    await fsWrite(path.join(dir, 'hangar-1.1.0.tar.gz'), 'alterado');
    const work2 = await mkdtemp(path.join(dir, 'work-'));
    await expect(fetchPackage(env.sys, { kind: 'dir', dir }, '1.1.0', work2)).rejects.toThrow(/checksum .* no coincide/);
    expect(await exists(path.join(work2, 'hangar-1.1.0.tar.gz'))).toBe(false);

    // Paquete que dice ser otra versión.
    await makePackage(dir, '1.2.0', { claims: '9.9.9' });
    const work3 = await mkdtemp(path.join(dir, 'work-'));
    const bad = await fetchPackage(env.sys, { kind: 'dir', dir }, '1.2.0', work3);
    await expect(unpackPackage(env.sys, bad, '1.2.0', work3)).rejects.toThrow(/dice ser la versión 9.9.9/);
    await expect(fetchPackage(env.sys, { kind: 'dir', dir }, '3.0.0', work3)).rejects.toThrow(/no existe/);
  });
});

describe('migraciones de configuración', () => {
  const MIGS = [exampleMigration];

  it('migra el texto conservando comentarios y es idempotente', () => {
    const out = migrateYamlText('server', SERVER(), 'server.yml', MIGS)!;
    expect(out.result).toEqual({ file: 'server.yml', kind: 'server', from: 1, to: 2, applied: ['900-ejemplo-puertos'] });
    expect(out.text).toContain('# Comentario del usuario: se conserva');
    expect(out.text).toContain('name: vps1 # nombre corto');
    expect(out.text).toMatch(/schema_version: 2/);
    expect(out.text).toMatch(/ports:\n {2}range:\n {4}- 3001\n {4}- 3999/);
    expect(migrateYamlText('server', out.text, 'server.yml', MIGS)).toBeUndefined();
    // Un rango ya definido no se toca.
    const own = migrateYamlText('server', SERVER('ports:\n  range: [4000, 4999]\n'), 'server.yml', MIGS)!;
    expect(own.text).toContain('range: [ 4000, 4999 ]');
  });

  it('migra server.yml, registros y state.json en disco; --check no escribe', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER());
    await env.put('etc/hangar/apps/api-tienda.yml', `schema_version: 1\n${API}`);
    await updateState(env.sys, (s) => {
      s.units['api-tienda-prod'] = { port: 3001 };
    });
    const pending = await pendingConfigMigrations(env.sys, MIGS);
    expect(pending.map((p) => [p.file.replaceAll('\\', '/'), p.from, p.to])).toEqual([
      ['server.yml', 1, 2],
      ['apps/api-tienda.yml', 1, 2],
      ['state.json', 1, 2],
    ]);
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toBe(SERVER());

    const r = await migrateConfigFiles(env.sys, MIGS);
    expect(r.files).toHaveLength(3);
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toMatch(/schema_version: 2/);
    // state.json se reescribe con el SCHEMA_VERSION del build (en el build de prueba incluye la migración).
    expect(r.files.at(-1)).toMatchObject({ file: 'state.json', from: 1, to: 2 });
    expect(JSON.parse(await readFile(env.sys.paths.stateFile, 'utf8'))).toMatchObject({ units: { 'api-tienda-prod': { port: 3001 } } });
    expect((await migrateConfigFiles(env.sys, MIGS)).files.filter((f) => f.kind !== 'state')).toEqual([]);
  });
});

describe('module', () => {
  it('activa y desactiva demo; idempotente; el script recibe DRY_RUN', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER());
    const r = await setModule(env.sys, 'demo', true);
    expect(r.changed).toBe(true);
    const call = env.runner.calls.find((c) => c.file === 'bash')!;
    expect(call.args[0]!.replaceAll('\\', '/')).toMatch(/installer\/modules\/demo\.sh$/);
    expect(call.args[1]).toBe('enable');
    expect(call.opts.env).toMatchObject({ DRY_RUN: '0' });
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toMatch(/modules:\n {2}demo: true/);
    expect((await setModule(env.sys, 'demo', true)).changed).toBe(false);
    expect((await listModules(env.sys)).find((m) => m.module === 'demo')).toEqual({ module: 'demo', enabled: true, available: true });
    const off = await setModule(env.sys, 'demo', false);
    expect(off.changed).toBe(true);
    expect(env.runner.calls.at(-1)!.args[1]).toBe('disable');
  });

  it('muestra los avisos del script aunque termine bien', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER());
    env.runner.on('bash', { stdout: '==> Módulo panel\n', stderr: 'W: algo de apt\naviso: Tailscale no está conectado\n' });
    await setModule(env.sys, 'demo', true);
    expect(env.logs).toContain('warn: Tailscale no está conectado');
    expect(env.logs.join('\n')).not.toContain('algo de apt');
  });

  it('rechaza módulos inexistentes o inválidos y no marca el módulo si el instalador falla', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER());
    await expect(setModule(env.sys, 'redis', true)).rejects.toThrow(/no trae el módulo "redis"/);
    await expect(setModule(env.sys, '../x', true)).rejects.toThrow(/inválido/);
    env.runner.on('bash', { exitCode: 1, stderr: 'apt falló' });
    await expect(setModule(env.sys, 'mysql', true)).rejects.toThrow(/apt falló/);
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toBe(SERVER());
  });
});

describe('config push / restore', () => {
  it('server.yml acepta en infra.repo lo mismo que config push (cualquier servidor git)', async () => {
    const schema = JSON.parse(await readFile(path.join(REPO_ROOT, 'schema', 'server.schema.json'), 'utf8')) as {
      properties: { infra: { properties: { repo: { pattern: string } } } };
    };
    expect(schema.properties.infra.properties.repo.pattern).toBe(INFRA_REPO.source.replaceAll('\\/', '/'));
    await env.put('etc/hangar/server.yml', SERVER('infra:\n  repo: git@10.0.0.5:infra/infra-vm.git\n'));
    const model = await loadConfig(env.sys.paths);
    expect(model.issues).toEqual([]);
    expect(model.server.infra?.repo).toBe('git@10.0.0.5:infra/infra-vm.git');
  });

  it('push sin infra.repo no hace nada; con repo usa la llave de infra', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER());
    expect(await configPush(env.sys, await loadConfig(env.sys.paths))).toEqual({ pushed: false, reason: 'server.yml no tiene infra.repo' });
    await env.put('etc/hangar/server.yml', SERVER('infra:\n  repo: git@github.com:the-difference/infra-vps1.git\n'));
    await env.put('etc/hangar/secrets/infra-push.key', 'llave');
    const r = await configPush(env.sys, await loadConfig(env.sys.paths));
    expect(r).toEqual({ pushed: true, repo: 'git@github.com:the-difference/infra-vps1.git', branch: 'main' });
    const push = env.runner.calls.find((c) => c.args.includes('push'))!;
    expect(push.args.slice(-3)).toEqual(['push', 'git@github.com:the-difference/infra-vps1.git', 'HEAD:refs/heads/main']);
    expect(push.opts.env?.GIT_SSH_COMMAND).toMatch(/StrictHostKeyChecking=accept-new .*-i .*infra-push\.key/);
  });

  it('si infra-push.key.pub no corresponde a la llave privada (servidor recuperado), se regenera', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER('infra:\n  repo: git@github.com:the-difference/infra-vps1.git\n'));
    await env.put('etc/hangar/secrets/infra-push.key', 'llave restaurada');
    await env.put('etc/hangar/secrets/infra-push.key.pub', 'ssh-ed25519 AAAAdelainstalacionnueva hangar-infra-vps1\n');
    env.runner.on((c: FakeCall) => c.file === 'ssh-keygen' && c.args[0] === '-y', { stdout: 'ssh-ed25519 AAAAdelallaverestaurada vieja\n' });
    await configPush(env.sys, await loadConfig(env.sys.paths));
    const pub = path.join(env.root, 'etc/hangar/secrets/infra-push.key.pub');
    expect(await readFile(pub, 'utf8')).toBe('ssh-ed25519 AAAAdelallaverestaurada hangar-infra\n');
    // Si ya corresponde, no se toca (conserva el comentario original).
    await fsWrite(pub, 'ssh-ed25519 AAAAdelallaverestaurada hangar-infra-vps1\n');
    await configPush(env.sys, await loadConfig(env.sys.paths));
    expect(await readFile(pub, 'utf8')).toBe('ssh-ed25519 AAAAdelallaverestaurada hangar-infra-vps1\n');
  });

  function fakeClone(t: TestEnv, server: string) {
    t.runner.on(
      (c: FakeCall) => c.file === 'git' && c.args[0] === 'clone',
      async (c) => {
        const dest = c.args.at(-1)!;
        await mkdir(path.join(dest, 'apps'), { recursive: true });
        await mkdir(path.join(dest, 'secrets'), { recursive: true });
        await fsWrite(path.join(dest, 'server.yml'), server);
        await fsWrite(path.join(dest, 'apps', 'api-tienda.yml'), API);
        await fsWrite(path.join(dest, 'secrets', 'no-deberia.key'), 'x');
        return {};
      },
    );
  }

  it('restore valida el repo, exige --yes si ya hay apps y nunca copia secrets/', async () => {
    env = await testEnv();
    await expect(configRestore(env.sys, 'https://github.com/a/b;rm -rf')).rejects.toThrow(/repo inválido/);
    await expect(configRestore(env.sys, 'git@github.com:a/../b')).rejects.toThrow(/repo inválido/);
    fakeClone(env, SERVER());
    const r = await configRestore(env.sys, 'git@github.com:the-difference/infra-vps1.git');
    expect(r).toEqual({ repo: 'git@github.com:the-difference/infra-vps1.git', files: ['server.yml', 'apps'], apps: ['api-tienda'] });
    expect(await readFile(path.join(env.sys.paths.appsDir, 'api-tienda.yml'), 'utf8')).toBe(API);
    expect(await exists(env.sys.paths.secretFile('no-deberia.key'))).toBe(false);
    expect(env.logs.some((l) => l.includes('contiene secrets/'))).toBe(true);
    await expect(configRestore(env.sys, 'git@github.com:the-difference/infra-vps1.git')).rejects.toThrow(/--yes/);
  });

  it('una configuración inválida en el repo no se copia', async () => {
    env = await testEnv();
    fakeClone(env, 'server:\n  name: "MAL NOMBRE"\n');
    await expect(configRestore(env.sys, 'https://github.com/the-difference/infra-vps1.git')).rejects.toThrow(/tiene errores/);
    expect(await exists(env.sys.paths.serverYml)).toBe(false);
  });
});

describe('self-update', () => {
  interface Opts {
    doctorAfter?: { id: string; level: string; message: string }[];
    installFails?: boolean;
    migrated?: string[];
  }

  async function setup(opts: Opts = {}) {
    env = await testEnv();
    const { dir, source } = await releasesDir();
    await makePackage(dir, '0.2.0');
    await env.put('etc/hangar/server.yml', SERVER(`updates:\n  source: ${source}\n`));
    await env.put('opt/hangar/0.1.0/bin/hangar', '');
    await symlinkAtomic(env.sys, '0.1.0', env.sys.paths.optCurrent);
    await updateState(env.sys, () => undefined);
    let head = 'aaaaaaa';
    const isBin = (c: FakeCall, v: string, sub: string) => c.file.replaceAll('\\', '/').endsWith(`opt/hangar/${v}/bin/hangar`) && c.args[0] === sub;
    env.runner
      .on((c) => c.file === 'git' && c.args.includes('rev-parse'), () => ({ stdout: `${head}\n` }))
      .on((c) => c.file === 'git' && c.args.includes('log'), { stdout: 'bbbbbbb hangar: migración de configuración\n' })
      .on(
        (c) => c.file === 'git' && c.args.includes('read-tree'),
        () => {
          head = 'ccccccc';
          return {};
        },
      )
      .on(
        (c) => c.file === 'bash' && c.args.includes('--upgrade'),
        async () => {
          if (opts.installFails) return { exitCode: 1, stderr: 'sin espacio en disco' };
          await env.put('opt/hangar/0.2.0/bin/hangar', '');
          return {};
        },
      )
      .on(
        (c) => c.file.replaceAll('\\', '/').endsWith('hangar-0.2.0/bin/hangar') && c.args[1] === 'upgrade-plan',
        { stdout: JSON.stringify({ version: '0.2.0', migrations: [], vhosts: [{ file: 'x.conf', diff: '+ nuevo' }] }) },
      )
      .on(
        (c) => isBin(c, '0.2.0', 'internal') && c.args[1] === 'upgrade-apply',
        () => {
          head = 'bbbbbbb';
          const migrations = opts.migrated ? [{ file: 'server.yml', kind: 'server', from: 1, to: 2, applied: opts.migrated }] : [];
          return { stdout: JSON.stringify({ migrations, regenerated: { system: false, vhosts: 2, skipped: [] } }) };
        },
      )
      .on((c) => isBin(c, '0.2.0', 'doctor'), { stdout: JSON.stringify({ checks: opts.doctorAfter ?? [] }) });
    return { model: await loadConfig(env.sys.paths) };
  }

  const current = async () => path.basename((await readLink(env.sys.paths.optCurrent))!);
  const appCommands = () => env.runner.commands().filter((c) => /pm2 |systemctl (restart|reload|stop|start) (?!nginx)|^mysql/.test(c));

  it('--check muestra el changelog y el plan de la versión nueva sin cambiar nada', async () => {
    const { model } = await setup();
    const r = await selfUpdate(env.sys, model, '0.2.0', { check: true });
    expect(r.changed).toBe(false);
    expect(r.check?.changelog).toBe('## 0.2.0\n- Novedad de 0.2.0');
    expect(r.check?.vhosts).toHaveLength(1);
    expect(await current()).toBe('0.1.0');
    expect(env.runner.calls.some((c) => c.args.includes('--upgrade'))).toBe(false);
  });

  it('instala, migra con el binario nuevo, activa y registra; no toca las apps', async () => {
    const { model } = await setup({ migrated: ['900-ejemplo-puertos'] });
    const r = await selfUpdate(env.sys, model, 'v0.2.0');
    expect(r).toMatchObject({ from: '0.1.0', to: '0.2.0', changed: true, doctor: { new_errors: [] } });
    expect(await current()).toBe('0.2.0');
    const tool = await readToolState(env.sys);
    expect(tool.previous).toBe('0.1.0');
    expect(tool.history.at(-1)).toMatchObject({ kind: 'update', result: 'ok', pre_commit: 'aaaaaaa', migrated: ['900-ejemplo-puertos'] });
    expect(appCommands()).toEqual([]);
    // El panel (si está activo) pasa a la versión nueva; las apps no se tocan.
    expect(env.runner.commands()).toContain('systemctl try-restart hangar-panel.service');
    // Ya activa: no hace nada.
    expect((await selfUpdate(env.sys, model, '0.2.0')).changed).toBe(false);
  });

  it('si doctor encuentra un error nuevo vuelve sola a la versión anterior y restaura la configuración', async () => {
    const { model } = await setup({ doctorAfter: [{ id: 'nginx', level: 'error', message: 'nginx -t falla' }] });
    await expect(selfUpdate(env.sys, model, '0.2.0')).rejects.toThrow(/volvió a 0.1.0: .*nginx -t falla/);
    expect(await current()).toBe('0.1.0');
    expect(env.runner.calls.some((c) => c.args.includes('read-tree') && c.args.includes('aaaaaaa'))).toBe(true);
    expect((await readToolState(env.sys)).history.at(-1)).toMatchObject({ result: 'reverted' });
    expect((await readToolState(env.sys)).previous).toBeUndefined();
    expect(appCommands()).toEqual([]);
  });

  it('si install.sh falla no cambia current', async () => {
    const { model } = await setup({ installFails: true });
    await expect(selfUpdate(env.sys, model, '0.2.0')).rejects.toThrow(/sin espacio en disco/);
    expect(await current()).toBe('0.1.0');
    expect(env.runner.calls.some((c) => c.args.includes('upgrade-apply'))).toBe(false);
  });

  it('--rollback exige --yes si la actualización migró la configuración y la deja como antes', async () => {
    const { model } = await setup({ migrated: ['900-ejemplo-puertos'] });
    await selfUpdate(env.sys, model, '0.2.0');
    await expect(selfRollback(env.sys)).rejects.toThrow(/deshace 1 commit\(s\)[\s\S]*--yes/);
    expect(await current()).toBe('0.2.0');
    const r = await selfRollback(env.sys, { yes: true });
    expect(r).toMatchObject({ from: '0.2.0', to: '0.1.0', changed: true, undone_commits: ['bbbbbbb hangar: migración de configuración'] });
    expect(await current()).toBe('0.1.0');
    expect(env.runner.calls.filter((c) => c.args.includes('read-tree')).at(-1)!.args).toContain('aaaaaaa');
    expect(env.runner.calls.some((c) => c.file.replaceAll('\\', '/').endsWith('opt/hangar/0.1.0/bin/hangar') && c.args[1] === 'regenerate')).toBe(true);
    expect((await readState(env.sys)).schema_version).toBe(1);
  });

  it('sin migraciones el rollback no pide confirmación', async () => {
    const { model } = await setup();
    await selfUpdate(env.sys, model, '0.2.0');
    expect(await selfRollback(env.sys)).toMatchObject({ to: '0.1.0', changed: true });
    await expect(selfRollback(env.sys)).resolves.toMatchObject({ to: '0.2.0' });
  });
});

describe('actualizar desde el panel (D-109)', () => {
  it('solo versiones finales, más nuevas y de la misma mayor', () => {
    expect(panelUpdateBlock('1.0.0', '1.1.0')).toBeUndefined();
    expect(panelUpdateBlock('1.0.0', '1.0.1')).toBeUndefined();
    expect(panelUpdateBlock('1.0.0', '1.1.0-rc.1')).toMatch(/finales/);
    expect(panelUpdateBlock('1.0.0', '2.0.0')).toMatch(/versión mayor/);
    expect(panelUpdateBlock('1.1.0', '1.0.0')).toMatch(/al día/);
    expect(panelUpdateBlock('1.1.0', '1.1.0')).toMatch(/al día/);
    expect(panelUpdateBlock('1.0.0', 'x')).toMatch(/inválida/);
  });

  it('el aviso sale de la última consulta de doctor y dice si el panel puede aplicarla', async () => {
    env = await testEnv();
    await symlinkAtomic(env.sys, '1.0.0', env.sys.paths.optCurrent);
    expect(await updateNotice(env.sys)).toBeUndefined();
    await env.put('var/lib/hangar/doctor.json', JSON.stringify({ version_check: { at: '2026-12-19T10:00:00Z', latest: '1.0.0' } }));
    expect(await updateNotice(env.sys)).toBeUndefined();
    await env.put('var/lib/hangar/doctor.json', JSON.stringify({ version_check: { at: '2026-12-19T10:00:00Z', latest: '1.2.0' } }));
    expect(await updateNotice(env.sys)).toEqual({ latest: '1.2.0', checked_at: '2026-12-19T10:00:00Z' });
    await env.put('var/lib/hangar/doctor.json', JSON.stringify({ version_check: { at: '2026-12-19T10:00:00Z', latest: '2.0.0' } }));
    expect((await updateNotice(env.sys))?.blocked).toMatch(/versión mayor/);
  });

  it('version --refresh consulta en el momento aunque la consulta del día ya esté hecha, y anota si falla (D-125)', async () => {
    env = await testEnv();
    await symlinkAtomic(env.sys, '1.0.0', env.sys.paths.optCurrent);
    await env.put('etc/hangar/server.yml', SERVER('updates:\n  source: github:org/hangar\n'));
    const model = await loadConfig(env.sys.paths);
    const before = env.sys.now().toISOString();
    await env.put('var/lib/hangar/doctor.json', JSON.stringify({ restarts: { x: 1 }, version_check: { at: before } }));
    let status = 200;
    const fetch = (async () => new Response(JSON.stringify([{ tag_name: 'v1.0.1', prerelease: false, draft: false, assets: [{ name: 'hangar-1.0.1.tar.gz' }, { name: 'SHA256SUMS' }] }]), { status })) as unknown as typeof globalThis.fetch;
    const sys = { ...env.sys, net: { ...env.sys.net, fetch } };
    // Sin --refresh no se guarda nada.
    expect(await versionInfo(sys, model)).toMatchObject({ latest: '1.0.1' });
    expect(await updateNotice(sys)).toBeUndefined();
    expect(await versionInfo(sys, model, { remember: true })).toMatchObject({ latest: '1.0.1', update_available: true });
    expect((await updateNotice(sys))?.latest).toBe('1.0.1');
    status = 404;
    expect((await versionInfo(sys, model, { remember: true })).error).toMatch(/404/);
    expect(await updateLookup(sys)).toMatchObject({ checked_at: expect.any(String), error: expect.stringMatching(/404/) });
    expect((await updateNotice(sys))?.latest).toBe('1.0.1');
    status = 200;
    await versionInfo(sys, model, { remember: true });
    expect((await updateLookup(sys)).error).toBeUndefined();
    expect((await readDoctorMemory(sys)).restarts).toEqual({ x: 1 });
  });

  it('upgrade-apply renueva los permisos del panel solo si está activo (D-127)', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER());
    await upgradeApply(env.sys);
    expect(await exists(env.sys.paths.panelSudoersFile)).toBe(false);
    await env.put('etc/sudoers.d/hangar-panel', '# regla de una versión vieja\n');
    expect((await upgradeApply(env.sys)).regenerated.system).toBe(true);
    expect(await readFile(env.sys.paths.panelSudoersFile, 'utf8')).toBe(await readFile(path.join(REPO_ROOT, 'templates/panel/sudoers'), 'utf8'));
    expect(env.runner.calls.some((c) => c.file === 'visudo')).toBe(true);
    expect((await upgradeApply(env.sys)).regenerated.system).toBe(false);
  });

  it('--background lanza una unidad aparte a nombre de quien la pidió y no deja dos a la vez', async () => {
    env = await testEnv();
    await symlinkAtomic(env.sys, '1.0.0', env.sys.paths.optCurrent);
    const sys = { ...env.sys, origin: 'panel' as const, actor: 'panel:ana', ip: '100.64.0.2' };
    await expect(startBackgroundUpdate(sys, '2.0.0')).rejects.toThrow(/versión mayor/);
    await expect(startBackgroundUpdate(sys, '1.1.0-rc.1')).rejects.toThrow(/finales/);
    const r = await startBackgroundUpdate(sys, '1.1.0');
    expect(r).toMatchObject({ from: '1.0.0', to: '1.1.0', started: true });
    expect(r.unit).toMatch(/^hangar-self-update-\d{14}$/);
    const call = env.runner.calls.find((c) => c.file === 'systemd-run')!;
    expect(call.args).toEqual([
      `--unit=${r.unit}`,
      '--collect',
      '--quiet',
      '--setenv=HANGAR_ORIGIN=panel',
      '--setenv=HANGAR_ACTOR=ana',
      '--setenv=HANGAR_ACTOR_IP=100.64.0.2',
      path.join(env.sys.paths.optVersion('1.0.0'), 'bin', 'hangar'),
      'self-update',
      '1.1.0',
      '--yes',
    ]);
    env.runner.on((c) => c.file === 'systemctl' && c.args[0] === 'list-units', { stdout: `${r.unit}.service loaded active running\n` });
    await expect(startBackgroundUpdate(sys, '1.1.0')).rejects.toThrow(/en curso/);
  });
});
