/**
 * M7 – Workflows reutilizables. Listo cuando los pasos de empaquetado y envío de cada workflow,
 * ejecutados localmente contra la VM con el mismo comando ssh, despliegan los ejemplos.
 * Los scripts se toman tal cual de .github/workflows (ver test/workflows/steps.ts).
 */
import { existsSync } from 'node:fs';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { bash, bashPath, FAKE_JQ, hasCommand, loadWorkflow, runner, stepScript, type Runner, type Workflow } from '../workflows/steps';
import { hasMultipass, ROOT, Vm } from './helpers';

const KEYS = path.join(ROOT, 'dev', 'keys');

describe.skipIf(!hasMultipass || !bash || !existsSync(path.join(KEYS, 'deploy-protected')))('M7: workflows contra la VM', () => {
  const vm = new Vm(process.env.HANGAR_VM_NAME ?? 'hangar');
  let ip = '';
  let knownHosts = '';
  let api: Workflow;
  let web: Workflow;

  /** Corre resolve y deploy como en GitHub; devuelve las salidas de resolve y el código del envío. */
  async function ship(r: Runner, wf: Workflow, o: { app: string; component?: string; branch: string; env?: string; repo: string; useProtected?: boolean }) {
    if (!hasCommand('jq')) await r.fake('jq', FAKE_JQ);
    const key = async (scope: string) => readFile(path.join(KEYS, `deploy-${scope}`), 'utf8');
    const common = { HOST: ip, PORT: '22', APP: o.app, COMPONENT: o.component ?? '', TARGET_ENV: o.env ?? '', BRANCH: o.branch };
    const prep = await r.run(stepScript(wf, 'resolve', 'Preparar SSH'), { cwd: r.dir, env: { PREFIX: 'dev', HOST: ip, KNOWN_HOSTS: knownHosts, KEY: await key('standard') } });
    expect(prep.code, prep.out).toBe(0);
    const resolved = await r.run(stepScript(wf, 'resolve', 'Resolver destinos con ci-gate'), { cwd: r.dir, env: common });
    expect(resolved.code, resolved.out).toBe(0);
    const isProtected = o.useProtected ?? resolved.outputs.protected === 'true';
    const prep2 = await r.run(stepScript(wf, 'deploy', 'Preparar SSH'), {
      cwd: r.dir,
      env: { PREFIX: 'dev', KNOWN_HOSTS: knownHosts, KEY_STANDARD: await key('standard'), KEY_PROTECTED: await key('protected'), PROTECTED: String(isProtected) },
    });
    expect(prep2.code, prep2.out).toBe(0);
    const sent = await r.run(stepScript(wf, 'deploy', 'Enviar a ci-gate'), { cwd: r.dir, env: { ...common, COMMIT: '7777777', REPO: o.repo } });
    return { resolved: resolved.outputs, code: sent.code, out: sent.out, summary: sent.summary };
  }

  beforeAll(async () => {
    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) throw new Error('falta el snapshot "instalado" (corre primero la prueba de M2)');
    ip = await vm.ip();
    knownHosts = `${ip} ${(await vm.exec(['cat', '/etc/ssh/ssh_host_ed25519_key.pub'])).out.trim().split(/\s+/).slice(0, 2).join(' ')}`;
    api = await loadWorkflow('deploy-api.yml');
    web = await loadWorkflow('deploy-static.yml');
    for (const name of ['demo-api', 'demo-proyecto']) {
      const text = (await readFile(path.join(ROOT, 'examples', 'registry', `${name}.yml`), 'utf8')).replaceAll('{{ip}}', ip);
      await vm.exec(['tee', `/etc/hangar/apps/${name}.yml`], { sudo: true, input: text });
      const a = await vm.hangar('apply', name, '--yes');
      expect(a.code, a.out + a.err).toBe(0);
    }
  }, 900_000);

  it('deploy-api.yml: empaqueta demo-api y la despliega en qa', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await cp(path.join(ROOT, 'examples', 'demo-api'), src, { recursive: true });
    const pack = await r.run(stepScript(api, 'build', 'Empaquetar (sin node_modules, .git ni .env)'), { cwd: src });
    expect(pack.code, pack.out).toBe(0);
    const s = await ship(r, api, { app: 'demo-api', branch: 'qa', repo: 'mi-org/demo-api' });
    expect(s.resolved.github_environment).toBe('auto');
    expect(s.code, s.out).toBe(0);
    expect(s.summary).toContain('"ok": true');
    expect((await vm.sh(`curl -sk https://qa-demo-api.${ip}.sslip.io/health`)).out).toContain('"ok":true');
  }, 600_000);

  it('prod pide el environment production: la llave standard se rechaza y la protegida despliega', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await cp(path.join(ROOT, 'examples', 'demo-api'), src, { recursive: true });
    await r.run(stepScript(api, 'build', 'Empaquetar (sin node_modules, .git ni .env)'), { cwd: src });
    const denied = await ship(r, api, { app: 'demo-api', branch: 'main', repo: 'mi-org/demo-api', useProtected: false });
    expect(denied.resolved.github_environment).toBe('production');
    expect(denied.code).toBe(4);
    const ok = await ship(r, api, { app: 'demo-api', branch: 'main', repo: 'mi-org/demo-api' });
    expect(ok.code, ok.out).toBe(0);
  }, 600_000);

  it.skipIf(!hasCommand('npm'))('deploy-static.yml con build: compila demo-web (Angular) y la despliega en demo-proyecto/web@qa', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await cp(path.join(ROOT, 'examples', 'demo-web'), src, { recursive: true, filter: (p) => !/node_modules|[\\/]dist|\.angular/.test(path.relative(path.join(ROOT, 'examples', 'demo-web'), p)) });
    const install = await r.run('npm ci --no-audit --no-fund', { cwd: src });
    expect(install.code, install.out).toBe(0);
    const build = await r.run(stepScript(web, 'build', 'Build'), { cwd: src, env: { BUILD_COMMAND: 'npm run build' } });
    expect(build.code, build.out).toBe(0);
    const output = 'dist/demo-web/browser';
    expect((await r.run(stepScript(web, 'build', 'Verificar la carpeta compilada'), { cwd: src, env: { OUTPUT: output } })).code).toBe(0);
    expect((await r.run(stepScript(web, 'build', 'Empaquetar'), { cwd: src, env: { OUTPUT: output } })).code).toBe(0);
    const s = await ship(r, web, { app: 'demo-proyecto', component: 'web', branch: 'qa', repo: 'mi-org/demo-proyecto' });
    expect(s.code, s.out).toBe(0);
    const host = `qa.proyecto.${ip}.sslip.io`;
    expect((await vm.sh(`curl -sk https://${host}/`)).out).toContain('<app-root>');
    expect((await vm.sh(`curl -sk https://${host}/assets/config.json`)).out).toContain('apiUrl');
  }, 900_000);

  it('deploy-static.yml con build: false: despliega la carpeta ya compilada en un entorno manual', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await cp(path.join(ROOT, 'examples', 'demo-web-prebuilt'), src, { recursive: true });
    expect((await r.run(stepScript(web, 'build', 'Empaquetar'), { cwd: src, env: { OUTPUT: 'www' } })).code).toBe(0);
    const s = await ship(r, web, { app: 'demo-proyecto', component: 'web', branch: 'feature/x', env: 'demo', repo: 'mi-org/demo-proyecto' });
    expect(s.code, s.out).toBe(0);
    expect((await vm.sh(`curl -sk https://demo.proyecto.${ip}.sslip.io/`)).out).toContain('estado');
  }, 600_000);

  it('bashPath deja las rutas listas para bash', () => {
    expect(bashPath(process.platform === 'win32' ? 'C:\\x\\y' : '/x/y')).toBe(process.platform === 'win32' ? '/c/x/y' : '/x/y');
  });
});
