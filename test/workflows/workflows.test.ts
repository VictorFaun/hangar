/**
 * Workflows de deploy (especificación 6, D-107): se arman desde templates/ci para el repo de cada
 * app. Estructura, valores por defecto y los pasos de Bash ejecutados localmente con un `ssh`
 * falso. El envío real contra la VM está en test/integration/m7.
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { beforeAll, describe, expect, it } from 'vitest';
import { bash, FAKE_JQ, hasCommand, loadWorkflow, ROOT, runner, stepScript, workflowText, type Workflow } from './steps';

let api: Workflow;
let web: Workflow;
beforeAll(async () => {
  api = await loadWorkflow('deploy-api.yml');
  web = await loadWorkflow('deploy-static.yml');
});

describe('estructura', () => {
  it('tres jobs; resolve y deploy son idénticos en los dos workflows', () => {
    for (const wf of [api, web]) expect(Object.keys(wf.jobs)).toEqual(['build', 'resolve', 'deploy']);
    expect(web.jobs.resolve).toEqual(api.jobs.resolve);
    expect(web.jobs.deploy).toEqual(api.jobs.deploy);
  });

  it('valores por defecto de la especificación, en env: para ajustarlos en el repo de la app', () => {
    const common = { HANGAR_WORKFLOW: '2', HANGAR_WORKING_DIRECTORY: '.', HANGAR_NODE: '24' };
    expect(api.env).toEqual({ ...common, HANGAR_TEST_COMMAND: 'npm test --if-present' });
    expect(web.env).toEqual({ ...common, HANGAR_BUILD: 'true', HANGAR_BUILD_COMMAND: 'npm run build', HANGAR_OUTPUT: 'www' });
    for (const wf of [api, web]) {
      expect(Object.keys(wf.on)).toEqual(['push', 'workflow_dispatch']);
      expect(wf.on.push).toEqual({ branches: ['main', 'qa'] });
    }
  });

  it('autocontenidos: no usan workflows ni acciones del repo de hangar', async () => {
    for (const file of ['deploy-api.yml', 'deploy-static.yml']) {
      const text = await workflowText(file);
      expect(text).not.toMatch(/uses: (?!actions\/)/);
      expect(text).not.toMatch(/hangar\/\.github/);
    }
  });

  it('solo el job deploy, dentro del environment que dice resolve, ve la llave protegida', () => {
    for (const wf of [api, web]) {
      expect(wf.jobs.deploy!.environment).toBe('${{ needs.resolve.outputs.github_environment }}');
      expect(wf.jobs.deploy!.needs).toEqual(['build', 'resolve']);
      for (const job of ['build', 'resolve']) expect(JSON.stringify(wf.jobs[job])).not.toContain('PROTECTED');
      expect(JSON.stringify(wf.jobs.resolve)).toContain('secrets.HOSTINGER1_DEPLOY_KEY');
    }
  });

  it('ningún script interpola expresiones: los datos entran por variables de entorno', async () => {
    for (const file of ['deploy-api.yml', 'deploy-static.yml', 'release.yml']) {
      const wf = await loadWorkflow(file);
      for (const job of Object.values(wf.jobs)) for (const s of job.steps) if (s.run) expect(s.run, `${file}: ${s.name}`).not.toContain('${{');
    }
  });
});

describe.skipIf(!bash || !hasCommand('tar'))('pasos de Bash', () => {
  it('API: empaqueta sin node_modules, .git ni .env', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await cp(path.join(ROOT, 'examples', 'demo-api'), src, { recursive: true });
    for (const f of ['node_modules/x/index.js', '.git/HEAD', '.env', '.env.production', 'sub/.env']) {
      await mkdir(path.dirname(path.join(src, f)), { recursive: true });
      await writeFile(path.join(src, f), 'SECRETO=1');
    }
    const res = await r.run(stepScript(api, 'build', 'Empaquetar (sin node_modules, .git ni .env)'), { cwd: src });
    expect(res.code, res.out).toBe(0);
    const list = String((await execa('tar', ['-tzf', 'hangar-package.tar.gz'], { cwd: r.temp })).stdout).split(/\r?\n/); // el tar de Windows termina las líneas con \r\n
    expect(list).toContain('./server.js');
    expect(list).toContain('./migrations/001-notas.sql');
    expect(list.filter((f) => /node_modules|\.git\/|\.env/.test(f))).toEqual([]);
  });

  it('static: exige la carpeta y su index.html, y empaqueta su contenido en la raíz', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await cp(path.join(ROOT, 'examples', 'demo-web-prebuilt'), src, { recursive: true });
    const verify = stepScript(web, 'build', 'Verificar la carpeta compilada');
    expect((await r.run(verify, { cwd: src, env: { OUTPUT: 'www' } })).code).toBe(0);
    const missing = await r.run(verify, { cwd: src, env: { OUTPUT: 'dist/demo/browser' } });
    expect(missing.code).toBe(1);
    expect(missing.out).toContain('::error::No existe la carpeta dist/demo/browser');
    await mkdir(path.join(src, 'vacia'));
    expect((await r.run(verify, { cwd: src, env: { OUTPUT: 'vacia' } })).out).toContain('no tiene index.html');

    const pack = await r.run(stepScript(web, 'build', 'Empaquetar'), { cwd: src, env: { OUTPUT: 'www' } });
    expect(pack.code, pack.out).toBe(0);
    const list = String((await execa('tar', ['-tzf', 'hangar-package.tar.gz'], { cwd: r.temp })).stdout).split(/\r?\n/); // el tar de Windows termina las líneas con \r\n
    expect(list).toContain('./index.html');
    expect(list).toContain('./assets/app.js');
  });

  it.skipIf(!hasCommand('git'))('static con build: false avisa si cambió src/ y no la carpeta compilada', async () => {
    const r = await runner();
    const src = path.join(r.dir, 'repo');
    await mkdir(path.join(src, 'src'), { recursive: true });
    await mkdir(path.join(src, 'www'), { recursive: true });
    const git = (...args: string[]) => execa('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: src });
    await git('init', '-q');
    await writeFile(path.join(src, 'src', 'app.ts'), '1');
    await writeFile(path.join(src, 'www', 'index.html'), '1');
    await git('add', '.');
    await git('commit', '-qm', 'uno');
    await writeFile(path.join(src, 'src', 'app.ts'), '2');
    await git('commit', '-qam', 'dos');
    const check = stepScript(web, 'build', 'Revisar build olvidado');
    const forgot = await r.run(check, { cwd: src, env: { OUTPUT: 'www' } });
    expect(forgot.code).toBe(0);
    expect(forgot.out).toContain('::warning::El último commit cambió src/ pero no www/');

    await writeFile(path.join(src, 'src', 'app.ts'), '3');
    await writeFile(path.join(src, 'www', 'index.html'), '3');
    await git('commit', '-qam', 'tres');
    expect((await r.run(check, { cwd: src, env: { OUTPUT: 'www' } })).out).not.toContain('::warning::');
  });

  /** ssh falso: guarda el pedido y la entrada, y responde según FAKE_CODE. */
  async function fakeServer(r: Awaited<ReturnType<typeof runner>>) {
    if (!hasCommand('jq')) await r.fake('jq', FAKE_JQ);
    await r.fake(
      'ssh',
      [
        'req="${*: -1}"',
        'printf "%s\\n" "$*" > "$RUNNER_TEMP/ssh-args"',
        'cat > "$RUNNER_TEMP/ssh-stdin"',
        'case $req in',
        '  resolve*) [[ ${FAKE_CODE:-0} == 0 ]] && echo \'{"targets":[],"environments":"prod","protected":true,"github_environment":"production"}\' ;;',
        '  deploy*) echo "log del deploy"; echo \'HANGAR_RESULT {"ok":false,"code":5}\' ;;',
        'esac',
        'exit "${FAKE_CODE:-0}"',
      ].join('\n'),
    );
  }

  it('resolve: arma el pedido, valida secrets y expone las salidas', async () => {
    const r = await runner();
    await fakeServer(r);
    const prep = stepScript(api, 'resolve', 'Preparar SSH');
    const noKey = await r.run(prep, { cwd: r.dir, env: { PREFIX: 'hostinger1', HOST: 'vps', KNOWN_HOSTS: 'vps ssh-ed25519 AAA', KEY: '' } });
    expect(noKey.code).toBe(1);
    expect(noKey.out).toContain('Falta el secret HOSTINGER1_DEPLOY_KEY');
    expect((await r.run(prep, { cwd: r.dir, env: { PREFIX: 'hostinger1', HOST: 'vps', KNOWN_HOSTS: 'vps ssh-ed25519 AAA', KEY: 'LLAVE' } })).code).toBe(0);
    expect(await readFile(path.join(r.home, '.ssh', 'hangar_key'), 'utf8')).toBe('LLAVE\n');

    const env = { HOST: 'vps.example.com', PORT: '2222', APP: 'clinica', COMPONENT: 'api', TARGET_ENV: '', BRANCH: 'main' };
    const res = await r.run(stepScript(api, 'resolve', 'Resolver destinos con ci-gate'), { cwd: r.dir, env });
    expect(res.code, res.out).toBe(0);
    expect(res.outputs).toEqual({ github_environment: 'production', environments: 'prod', protected: 'true' });
    const args = await readFile(path.join(r.temp, 'ssh-args'), 'utf8');
    expect(args).toContain('-p 2222');
    expect(args).toContain('StrictHostKeyChecking=yes');
    expect(args.trim().endsWith('deploy@vps.example.com resolve clinica/api main')).toBe(true);

    const none = await r.run(stepScript(api, 'resolve', 'Resolver destinos con ci-gate'), { cwd: r.dir, env: { ...env, FAKE_CODE: '3', TARGET_ENV: 'demo' } });
    expect(none.code).toBe(3);
    expect(none.out).toContain('::error::Ningún entorno de clinica/api despliega desde la rama main');
    expect((await readFile(path.join(r.temp, 'ssh-args'), 'utf8')).trim().endsWith('resolve clinica/api main demo')).toBe(true);
  });

  it('deploy: usa la llave protegida solo si resolve lo pide, envía el paquete y propaga el código', async () => {
    const r = await runner();
    await fakeServer(r);
    const prep = stepScript(api, 'deploy', 'Preparar SSH');
    const base = { PREFIX: 'hostinger1', KNOWN_HOSTS: 'vps ssh-ed25519 AAA', KEY_STANDARD: 'NORMAL', KEY_PROTECTED: '' };
    const missing = await r.run(prep, { cwd: r.dir, env: { ...base, PROTECTED: 'true' } });
    expect(missing.code).toBe(1);
    expect(missing.out).toContain('Falta el secret HOSTINGER1_DEPLOY_KEY_PROTECTED en el environment production');
    await r.run(prep, { cwd: r.dir, env: { ...base, PROTECTED: 'false', KEY_PROTECTED: 'PROT' } });
    expect(await readFile(path.join(r.home, '.ssh', 'hangar_key'), 'utf8')).toBe('NORMAL\n');
    await r.run(prep, { cwd: r.dir, env: { ...base, PROTECTED: 'true', KEY_PROTECTED: 'PROT' } });
    expect(await readFile(path.join(r.home, '.ssh', 'hangar_key'), 'utf8')).toBe('PROT\n');

    await writeFile(path.join(r.temp, 'hangar-package.tar.gz'), 'PAQUETE');
    const send = stepScript(api, 'deploy', 'Enviar a ci-gate');
    const env = { HOST: 'vps', PORT: '', APP: 'demo-api', COMPONENT: '', TARGET_ENV: '', BRANCH: 'qa', COMMIT: 'abc1234', REPO: 'mi-org/demo-api' };
    const ok = await r.run(send, { cwd: r.dir, env });
    expect(ok.code, ok.out).toBe(0);
    expect(await readFile(path.join(r.temp, 'ssh-stdin'), 'utf8')).toBe('PAQUETE');
    expect((await readFile(path.join(r.temp, 'ssh-args'), 'utf8')).trim().endsWith('deploy@vps deploy demo-api abc1234 qa mi-org/demo-api')).toBe(true);
    expect(ok.summary).toContain('### Hangar: demo-api');
    expect(ok.summary).toContain('"code": 5');
    // Con la revisión del workflow (D-107), ci-gate la recibe al final del pedido.
    const withRev = await r.run(send, { cwd: r.dir, env: { ...env, WORKFLOW: '2' } });
    expect(withRev.code, withRev.out).toBe(0);
    expect((await readFile(path.join(r.temp, 'ssh-args'), 'utf8')).trim().endsWith('hangar-deploy@vps deploy demo-api abc1234 qa mi-org/demo-api --workflow=2')).toBe(true);

    const failed = await r.run(send, { cwd: r.dir, env: { ...env, FAKE_CODE: '5', TARGET_ENV: 'demo' } });
    expect(failed.code).toBe(5);
    expect(failed.out).toContain('log del deploy');
    expect(failed.out).toContain('::error::El healthcheck falló');
  });
});
