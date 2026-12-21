import { chmod, mkdir, readdir, readFile, stat, writeFile as fsWrite } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { appKeys, ciSetup, rotateKeys, secretPrefix, WORKFLOW_REVISION } from '../src/ci';
import { ciConfig } from '../src/ciconfig';
import { authorizedKeyLine, listDeployKeys, parseKeyLine, removeAppKeys } from '../src/deploykeys';
import { VERSION } from '../src/version';
import { loadConfig } from '../src/config/load';
import { exists } from '../src/fsx';
import { parseRef } from '../src/naming';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const SERVER = (extra = '') => `schema_version: 1
server:
  name: vps-1
  admin_user: ubuntu
  email: dev@example.com
  timezone: America/Santiago
  public_ip: 203.0.113.10
${extra}certs:
  mode: self-signed
updates:
  source: github:the-difference/hangar
`;

const CLINICA = `name: clinica
base_domain: clinica.cl
components:
  api:
    type: api
    repo: mi-org/clinica
  web:
    type: static
    repo: mi-org/clinica
environments:
  prod:
    branch: main
    database: clinica
  qa:
    branch: qa
    database: clinica_qa
  demo:
    deploy: manual
    database: clinica_demo
`;

const API = `name: api-tienda
type: api
repo: mi-org/api-tienda
node: 22
environments:
  prod:
    domain: api.tienda.cl
    branch: main
`;

async function setup(server = SERVER()): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', server);
  await t.put('etc/hangar/apps/clinica.yml', CLINICA);
  await t.put('etc/hangar/apps/api-tienda.yml', API);
  await t.put('etc/ssh/ssh_host_ed25519_key.pub', 'ssh-ed25519 AAAAC3Nza root@vps\n');
  return t;
}

describe('ci setup', () => {
  it('prefijo de secrets sin guiones', () => {
    expect(secretPrefix('vps-1')).toBe('VPS_1');
    expect(secretPrefix('hostinger1')).toBe('HOSTINGER1');
  });

  it('API sola: secrets con valores conocidos, environments y workflow', async () => {
    env = await setup();
    const r = await ciSetup(env.sys, await loadConfig(env.sys.paths), parseRef('api-tienda'));
    expect(r.repo).toBe('mi-org/api-tienda');
    expect(r.secrets.map((s) => [s.name, s.scope, s.value])).toEqual([
      ['VPS_1_HOST', 'repo', '203.0.113.10'],
      ['VPS_1_PORT', 'repo', '22'],
      ['VPS_1_KNOWN_HOSTS', 'repo', '203.0.113.10 ssh-ed25519 AAAAC3Nza'],
      ['VPS_1_DEPLOY_KEY', 'repo', undefined],
      ['VPS_1_DEPLOY_KEY_PROTECTED', 'production', undefined],
    ]);
    expect(r.environments.map((e) => e.name)).toEqual(['production', 'auto']);
    expect(r.command).toBe('scripts/setup-github-repo.sh mi-org/api-tienda vps_1');
    expect(r.units).toHaveLength(1);
    const yaml = r.units[0]!.yaml;
    // Autocontenido (D-107): no menciona el repo de hangar ni usa workflows de otro repo.
    expect(yaml).not.toMatch(/uses: [^\n]*hangar/);
    expect(yaml).not.toContain('the-difference/hangar');
    expect(yaml).toContain(`# Generado por hangar ${VERSION} con \`hangar ci setup api-tienda\` (workflow revisión ${WORKFLOW_REVISION}).`);
    expect(yaml).toContain('branches: ["main"]');
    expect(yaml).toContain('HANGAR_NODE: "22"');
    expect(yaml).toContain(`HANGAR_WORKFLOW: "${WORKFLOW_REVISION}"`);
    expect(yaml).toContain('HOST: ${{ secrets.VPS_1_HOST }}');
    expect(yaml).toContain('PREFIX: vps_1');
    expect(yaml).toContain('APP: api-tienda');
    expect(yaml).toContain('COMPONENT: ""');
    expect(yaml).toContain('group: hangar-vps_1-api-tienda-${{ needs.resolve.outputs.environments }}');
    expect(yaml).toContain('--workflow=$WORKFLOW');
    expect(yaml).not.toContain('<%');
    expect(r.warnings).toEqual([]);
  });

  it('proyecto con repo compartido: un workflow por componente que filtra su carpeta', async () => {
    env = await setup();
    const r = await ciSetup(env.sys, await loadConfig(env.sys.paths), parseRef('clinica'));
    expect(r.units.map((u) => [u.ref, u.workflow, u.file])).toEqual([
      ['clinica/api', 'deploy-api.yml', '.github/workflows/deploy-api.yml'],
      ['clinica/web', 'deploy-static.yml', '.github/workflows/deploy-web.yml'],
    ]);
    const web = r.units[1]!;
    expect(web.branches).toEqual(['main', 'qa']);
    expect(web.manualEnvs).toEqual(['demo']);
    expect(web.protectedEnvs).toEqual(['prod']);
    expect(web.yaml).toContain("paths: ['web/**']");
    expect(web.yaml).toContain('COMPONENT: "web"');
    expect(web.yaml).toContain('HANGAR_WORKING_DIRECTORY: "web"');
    expect(web.yaml).toContain('HANGAR_OUTPUT: "www"');
    expect(web.yaml).toContain('group: hangar-vps_1-clinica-web-${{ needs.resolve.outputs.environments }}');
    const one = await ciSetup(env.sys, await loadConfig(env.sys.paths), parseRef('clinica/api'));
    expect(one.units.map((u) => u.ref)).toEqual(['clinica/api']);
  });

  it('los workflows generados pasan actionlint (web, API y componente de proyecto)', async () => {
    env = await setup();
    const { createLinter } = (await import('actionlint')) as { createLinter: () => Promise<(text: string, file: string) => { line: number; message: string }[]> };
    const lint = await createLinter();
    const model = await loadConfig(env.sys.paths);
    const units = [...(await ciSetup(env.sys, model, parseRef('api-tienda'))).units, ...(await ciSetup(env.sys, model, parseRef('clinica'))).units];
    expect(units.map((u) => u.workflow).sort()).toEqual(['deploy-api.yml', 'deploy-api.yml', 'deploy-static.yml']);
    for (const u of units) expect(lint(u.yaml, u.file).map((e) => `${u.ref}:${e.line}: ${e.message}`)).toEqual([]);
  });

  it('puerto SSH propio en known_hosts y aviso sin IP pública', async () => {
    env = await setup(SERVER('  ssh_port: 2222\n').replace('  public_ip: 203.0.113.10\n', ''));
    const sys = { ...env.sys, net: { ...env.sys.net, localAddresses: () => ['10.0.0.4'] } };
    const r = await ciSetup(sys, await loadConfig(env.sys.paths), parseRef('api-tienda'));
    expect(r.secrets.find((s) => s.name === 'VPS_1_PORT')!.value).toBe('2222');
    expect(r.secrets.find((s) => s.name === 'VPS_1_HOST')!.value).toBeUndefined();
    expect(r.warnings.join(' ')).toContain('server.public_ip');
    const withIp = await ciSetup(env.sys, await loadConfig(env.sys.paths), parseRef('api-tienda'));
    expect(withIp.secrets.find((s) => s.name === 'VPS_1_KNOWN_HOSTS')!.value).toBe('[203.0.113.10]:2222 ssh-ed25519 AAAAC3Nza');
  });

  it('rechaza entornos y componentes inexistentes', async () => {
    env = await setup();
    const m = await loadConfig(env.sys.paths);
    await expect(ciSetup(env.sys, m, parseRef('api-tienda@prod'))).rejects.toThrow(/sin entorno/);
    await expect(ciSetup(env.sys, m, parseRef('clinica/worker'))).rejects.toThrow(/no tiene el componente/);
  });
});

describe('ci rotate-keys', () => {
  function fakeKeygen(t: TestEnv) {
    let n = 0;
    t.runner.on('ssh-keygen', async (c) => {
      const file = c.args[c.args.indexOf('-f') + 1]!;
      n++;
      await fsWrite(file, `PRIVADA-${n}\n`);
      await fsWrite(`${file}.pub`, `ssh-ed25519 PUB${n} ${c.args[c.args.indexOf('-C') + 1]}\n`);
      return {};
    });
  }

  it('reemplaza solo la línea del alcance, devuelve la privada y no la deja en el servidor', async () => {
    env = await setup();
    fakeKeygen(env);
    const ak = env.sys.paths.deployAuthorizedKeys;
    await env.put('home/hangar-deploy/.ssh/authorized_keys', `${authorizedKeyLine('standard', 'ssh-ed25519 VIEJA1 hangar-standard')}\n${authorizedKeyLine('protected', 'ssh-ed25519 VIEJA2 hangar-protected')}\n`);
    const m = await loadConfig(env.sys.paths);
    await expect(rotateKeys(env.sys, m, ['standard'])).rejects.toThrow(/--yes/);

    const r = await rotateKeys(env.sys, m, ['standard'], { yes: true });
    expect(r).toEqual([{ scope: 'standard', publicKey: 'ssh-ed25519 PUB1 hangar-standard', privateKey: 'PRIVADA-1\n', secret: 'VPS_1_DEPLOY_KEY' }]);
    const lines = (await readFile(ak, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('VIEJA2');
    expect(lines[1]).toBe('command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=standard",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 PUB1 hangar-standard');
    expect(await readdir(env.sys.paths.tmpDir)).toEqual([]);
  });

  it('las dos llaves y --dry-run sin cambios', async () => {
    env = await setup();
    fakeKeygen(env);
    const m = await loadConfig(env.sys.paths);
    const dry = { ...env.sys, dryRun: true, changes: [] };
    const d = await rotateKeys(dry, m);
    expect(d.map((k) => [k.scope, k.privateKey])).toEqual([
      ['standard', undefined],
      ['protected', undefined],
    ]);
    expect(await exists(env.sys.paths.deployAuthorizedKeys)).toBe(false);
    expect(env.runner.calls).toEqual([]);
    const r = await rotateKeys(env.sys, m, undefined, { yes: true });
    expect(r.map((k) => k.secret)).toEqual(['VPS_1_DEPLOY_KEY', 'VPS_1_DEPLOY_KEY_PROTECTED']);
    expect((await readFile(env.sys.paths.deployAuthorizedKeys, 'utf8')).trim().split('\n')).toHaveLength(2);
  });
});

describe('ci keys (llaves de una app, D-110)', () => {
  function fakeKeygen(t: TestEnv) {
    let n = 0;
    t.runner.on('ssh-keygen', async (c) => {
      const file = c.args[c.args.indexOf('-f') + 1]!;
      n++;
      await fsWrite(file, `PRIVADA-${n}\n`);
      await fsWrite(`${file}.pub`, `ssh-ed25519 PUB${n} ${c.args[c.args.indexOf('-C') + 1]}\n`);
      return {};
    });
  }

  it('la línea de una app fija --app y se reconoce', () => {
    const line = authorizedKeyLine('standard', 'ssh-ed25519 AAA hangar-standard-clinica', 'clinica');
    expect(line).toBe('command="sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=standard --app=clinica",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAA hangar-standard-clinica');
    expect(parseKeyLine(line)).toEqual({ scope: 'standard', app: 'clinica' });
    expect(parseKeyLine(authorizedKeyLine('protected', 'ssh-ed25519 B x'))).toEqual({ scope: 'protected' });
    expect(parseKeyLine('ssh-ed25519 AAA alguien')).toBeUndefined();
    expect(() => authorizedKeyLine('standard', 'ssh-ed25519 AAA', 'Mala App')).toThrow(/inválida/);
  });

  it('crea las dos llaves de la app sin tocar las del servidor ni las de otras apps; reemplazar pide --yes', async () => {
    env = await setup();
    fakeKeygen(env);
    const ak = env.sys.paths.deployAuthorizedKeys;
    await env.put('home/hangar-deploy/.ssh/authorized_keys', `${authorizedKeyLine('standard', 'ssh-ed25519 SERV1 hangar-standard')}\n${authorizedKeyLine('protected', 'ssh-ed25519 SERV2 hangar-protected')}\n${authorizedKeyLine('standard', 'ssh-ed25519 OTRA hangar-standard-api-tienda', 'api-tienda')}\n`);
    const m = await loadConfig(env.sys.paths);

    const r = await appKeys(env.sys, m, 'clinica');
    expect(r.replaced).toBe(false);
    expect(r.keys.map((k) => [k.scope, k.secret, k.privateKey])).toEqual([
      ['standard', 'VPS_1_DEPLOY_KEY', 'PRIVADA-1\n'],
      ['protected', 'VPS_1_DEPLOY_KEY_PROTECTED', 'PRIVADA-2\n'],
    ]);
    expect(await listDeployKeys(env.sys)).toEqual([{ scope: 'standard' }, { scope: 'protected' }, { scope: 'standard', app: 'api-tienda' }, { scope: 'standard', app: 'clinica' }, { scope: 'protected', app: 'clinica' }]);
    expect(await readdir(env.sys.paths.tmpDir)).toEqual([]);

    await expect(appKeys(env.sys, m, 'clinica')).rejects.toThrow(/--yes/);
    const again = await appKeys(env.sys, m, 'clinica', { yes: true });
    expect(again.replaced).toBe(true);
    const text = await readFile(ak, 'utf8');
    expect(text).not.toContain('PUB1 ');
    expect(text).toContain('PUB3 hangar-standard-clinica');
    expect(text).toContain('SERV1');
    expect(text).toContain('OTRA');

    // rotate-keys cambia solo las del servidor.
    await rotateKeys(env.sys, m, ['standard'], { yes: true });
    const after = await readFile(ak, 'utf8');
    expect(after).not.toContain('SERV1');
    expect(after).toContain('PUB3 hangar-standard-clinica');

    const setupInfo = await ciSetup(env.sys, m, parseRef('clinica'));
    expect(setupInfo.keys).toEqual({ app: ['standard', 'protected'], server: ['standard', 'protected'] });

    expect(await removeAppKeys(env.sys, 'clinica')).toBe(true);
    expect(await removeAppKeys(env.sys, 'clinica')).toBe(false);
    expect((await listDeployKeys(env.sys)).filter((k) => k.app === 'clinica')).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('no cambia los permisos de /var/lib/hangar/tmp (ahí escribe ci-gate)', async () => {
    env = await setup();
    fakeKeygen(env);
    await mkdir(env.sys.paths.tmpDir, { recursive: true });
    await chmod(env.sys.paths.tmpDir, 0o2770);
    const m = await loadConfig(env.sys.paths);
    await appKeys(env.sys, m, 'clinica');
    await rotateKeys(env.sys, m, ['standard'], { yes: true });
    expect((await stat(env.sys.paths.tmpDir)).mode & 0o7777).toBe(0o2770);
  });

  it('app desconocida y --dry-run sin cambios', async () => {
    env = await setup();
    fakeKeygen(env);
    const m = await loadConfig(env.sys.paths);
    await expect(appKeys(env.sys, m, 'nada')).rejects.toThrow();
    const dry = { ...env.sys, dryRun: true, changes: [] };
    const d = await appKeys(dry, m, 'clinica');
    expect(d.keys.map((k) => k.privateKey)).toEqual([undefined, undefined]);
    expect(await exists(env.sys.paths.deployAuthorizedKeys)).toBe(false);
    expect(env.runner.calls).toEqual([]);
  });

  it('ci setup cuenta el último deploy desde GitHub', async () => {
    env = await setup();
    await env.put('var/lib/hangar/workflows.json', JSON.stringify({ 'clinica/api@qa': { revision: 2, repo: 'mi-org/clinica', at: '2026-12-01T10:00:00.000Z' }, 'clinica/web@prod': { revision: 1, repo: 'mi-org/clinica', at: '2026-12-02T10:00:00.000Z' }, 'api-tienda@prod': { revision: 2, repo: 'mi-org/api-tienda', at: '2026-12-03T10:00:00.000Z' } }));
    const m = await loadConfig(env.sys.paths);
    const r = await ciSetup(env.sys, m, parseRef('clinica'));
    expect(r.last_deploy).toEqual({ ref: 'clinica/web@prod', revision: 1, repo: 'mi-org/clinica', at: '2026-12-02T10:00:00.000Z' });
    expect(r.keys).toEqual({ app: [], server: [] });
  });
});

describe('ci config (asistente del workflow, D-116)', () => {
  const read = (t: TestEnv, app: string) => readFile(t.sys.paths.appFile(app), 'utf8');

  it('sin cambios muestra los valores por defecto y la rama de cada entorno', async () => {
    env = await setup();
    const r = await ciConfig(env.sys, await loadConfig(env.sys.paths), parseRef('clinica/web'));
    expect(r.changed).toBe(false);
    expect(r.ci).toEqual({});
    expect(r.effective).toEqual({ build: true, build_command: 'npm run build', output: 'www', working_directory: 'web', test_command: 'npm test --if-present' });
    expect(r.envs).toEqual([
      { env: 'prod', branch: 'main', deploy: 'auto', protected: true },
      { env: 'qa', branch: 'qa', deploy: 'auto', protected: false },
      { env: 'demo', deploy: 'manual', protected: false },
    ]);
  });

  it('web de un proyecto: guarda ci:, Node y ramas en el registro, conserva comentarios y el workflow los usa', async () => {
    env = await setup();
    await env.put('etc/hangar/apps/clinica.yml', `# Proyecto de la clínica\n${CLINICA}`);
    const r = await ciConfig(env.sys, await loadConfig(env.sys.paths), parseRef('clinica/web'), {
      ci: { build: true, build_command: 'npm run build -- --mode prod', output: 'dist', working_directory: 'frontend' },
      node: '22',
      branches: { qa: 'release/qa' },
    });
    expect(r.changed).toBe(true);
    expect(r.ci).toEqual({ build: true, build_command: 'npm run build -- --mode prod', output: 'dist', working_directory: 'frontend' });
    expect(r.node).toBe('22');
    const text = await read(env, 'clinica');
    expect(text).toContain('# Proyecto de la clínica');
    expect(text).toMatch(/web:\n {4}type: static\n {4}repo: mi-org\/clinica\n {4}ci:\n {6}build: true/);
    // La rama va en el bloque del componente en ese entorno: la API sigue en qa.
    const model = await loadConfig(env.sys.paths);
    const units = (app: string, c: string) => model.apps.get(app)!.units.filter((u) => u.component === c);
    expect(units('clinica', 'web').find((u) => u.env === 'qa')!.branch).toBe('release/qa');
    expect(units('clinica', 'api').find((u) => u.env === 'qa')!.branch).toBe('qa');
    const setupR = await ciSetup(env.sys, model, parseRef('clinica/web'));
    const yaml = setupR.units[0]!.yaml;
    expect(yaml).toContain('HANGAR_OUTPUT: "dist"');
    expect(yaml).toContain('HANGAR_BUILD_COMMAND: "npm run build -- --mode prod"');
    expect(yaml).toContain('HANGAR_WORKING_DIRECTORY: "frontend"');
    expect(yaml).toContain('HANGAR_NODE: "22"');
    expect(yaml).toContain('branches: ["main", "release/qa"]');
    expect(setupR.units[0]!.ci.output).toBe('dist');
    expect(env.logs.join('\n')).not.toContain('warn');
  });

  it('volver al valor por defecto quita la clave y la sección vacía', async () => {
    env = await setup();
    await ciConfig(env.sys, await loadConfig(env.sys.paths), parseRef('api-tienda'), { ci: { test_command: 'npm run test:ci' } });
    expect(await read(env, 'api-tienda')).toContain('test_command: npm run test:ci');
    const r = await ciConfig(env.sys, await loadConfig(env.sys.paths), parseRef('api-tienda'), { ci: { test_command: null } });
    expect(r.effective.test_command).toBe('npm test --if-present');
    expect(await read(env, 'api-tienda')).not.toContain('ci:');
  });

  it('app simple: la rama va en su entorno; quitarla la deja solo manual', async () => {
    env = await setup();
    const r = await ciConfig(env.sys, await loadConfig(env.sys.paths), parseRef('api-tienda'), { branches: { prod: 'master' } });
    expect(r.envs).toEqual([{ env: 'prod', branch: 'master', deploy: 'auto', protected: true }]);
    const r2 = await ciConfig(env.sys, await loadConfig(env.sys.paths), parseRef('api-tienda'), { branches: { prod: '' } });
    expect(r2.envs[0]!.branch).toBeUndefined();
  });

  it('rechaza valores inválidos sin escribir nada', async () => {
    env = await setup();
    const m = await loadConfig(env.sys.paths);
    const before = await read(env, 'clinica');
    const bad: [string, Parameters<typeof ciConfig>[3]][] = [
      ['clinica/web', { ci: { output: '../etc' } }],
      ['clinica/web', { ci: { output: '/var/www' } }],
      ['clinica/web', { ci: { build_command: 'echo ${{ secrets.X }}' } }],
      ['clinica/web', { ci: { build_command: 'a\nb' } }],
      ['clinica/web', { ci: { test_command: 'npm test' } }],
      ['clinica/api', { ci: { output: 'dist' } }],
      ['clinica/api', { node: '22' }],
      ['clinica/web', { ci: { build: 'si' as unknown as boolean } }],
      ['clinica/web', { node: '22; rm' }],
      ['clinica/web', { branches: { prod: '-x' } }],
      ['clinica/web', { branches: { nada: 'main' } }],
      ['clinica', { ci: { output: 'dist' } }],
      ['clinica/web@prod', { ci: { output: 'dist' } }],
    ];
    for (const [ref, input] of bad) await expect(ciConfig(env.sys, m, parseRef(ref), input), `${ref} ${JSON.stringify(input)}`).rejects.toThrow();
    expect(await read(env, 'clinica')).toBe(before);
  });

  it('--dry-run valida sin escribir', async () => {
    env = await setup();
    const dry = { ...env.sys, dryRun: true, changes: [] };
    const before = await read(env, 'api-tienda');
    const r = await ciConfig(dry, await loadConfig(env.sys.paths), parseRef('api-tienda'), { ci: { working_directory: 'server' } });
    expect(r.effective.working_directory).toBe('server');
    expect(await read(env, 'api-tienda')).toBe(before);
  });
});
