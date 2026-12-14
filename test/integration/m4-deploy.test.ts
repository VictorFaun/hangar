/**
 * M4 – Releases y deploy. Listo cuando: desde el PC, con `tar | ssh`, se despliegan los proyectos
 * de ejemplo; un healthcheck que falla vuelve solo a la versión anterior; dos deploys simultáneos
 * al mismo entorno no se pisan; y la llave `standard` no puede desplegar en `prod`.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { create } from 'tar';
import { beforeAll, describe, expect, it } from 'vitest';
import { hasMultipass, ROOT, Vm } from './helpers';

const KEYS = path.join(ROOT, 'dev', 'keys');

describe.skipIf(!hasMultipass || !existsSync(path.join(KEYS, 'deploy-standard')))('M4: deploy con ci-gate', () => {
  const vm = new Vm(process.env.HANGAR_VM_NAME ?? 'hangar');
  let ip = '';

  /** tar | ssh deploy@vm <pedido>, como hace el workflow. */
  async function gate(scope: 'standard' | 'protected', request: string, dir?: string, files: string[] = ['.']) {
    const input = dir ? Buffer.concat(await streamToBuffers(create({ gzip: true, cwd: dir, portable: true }, files))) : undefined;
    const r = await execa(
      'ssh',
      ['-i', path.join(KEYS, `deploy-${scope}`), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'IdentitiesOnly=yes', `deploy@${ip}`, request],
      { reject: false, ...(input ? { input } : {}) },
    );
    return { code: r.exitCode ?? 1, out: String(r.stdout), err: String(r.stderr) };
  }

  beforeAll(async () => {
    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) throw new Error('falta el snapshot "instalado" (corre primero la prueba de M2)');
    ip = await vm.ip();
    for (const name of ['demo-api', 'demo-fallida', 'demo-proyecto']) {
      const text = (await readFile(path.join(ROOT, 'examples', 'registry', `${name}.yml`), 'utf8')).replaceAll('{{ip}}', ip);
      await vm.exec(['tee', `/etc/hangar/apps/${name}.yml`], { sudo: true, input: text });
      const a = await vm.hangar('apply', name, '--yes');
      expect(a.code, a.out + a.err).toBe(0);
    }
  }, 900_000);

  it('ping responde la versión', async () => {
    const r = await gate('standard', 'ping');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^hangar \d+\.\d+\.\d+/);
  });

  it('despliega demo-api en qa y responde por HTTPS', async () => {
    const r = await gate('standard', 'deploy demo-api 1111111 qa mi-org/demo-api', path.join(ROOT, 'examples', 'demo-api'), ['package.json', 'package-lock.json', 'server.js', 'migrations']);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toMatch(/HANGAR_RESULT \{"ok":true/);
    const h = await vm.sh(`curl -sk https://qa-demo-api.${ip}.sslip.io/health`);
    expect(h.out).toContain('"ok":true');
  }, 600_000);

  it('la llave standard no puede desplegar en prod (código 4) y el repo debe coincidir', async () => {
    const r = await gate('standard', 'deploy demo-api 2222222 main mi-org/demo-api', path.join(ROOT, 'examples', 'demo-api'), ['server.js']);
    expect(r.code).toBe(4);
    const repo = await gate('standard', 'deploy demo-api 2222222 qa otro/demo-api', path.join(ROOT, 'examples', 'demo-api'), ['server.js']);
    expect(repo.code).toBe(4);
    const bad = await gate('standard', 'deploy demo-api 2222222 qa mi-org/demo-api;id');
    expect(bad.code).toBe(2);
  }, 300_000);

  it('un healthcheck que falla vuelve solo a la versión anterior (código 5)', async () => {
    const ok = await gate('standard', 'deploy demo-fallida 3333333 qa mi-org/demo-fallida', path.join(ROOT, 'examples', 'demo-api'), ['package.json', 'package-lock.json', 'server.js']);
    expect(ok.code, ok.out + ok.err).toBe(0);
    const before = await vm.sh('readlink /srv/apps/demo-fallida/qa/current');
    const bad = await gate('standard', 'deploy demo-fallida 4444444 qa mi-org/demo-fallida', path.join(ROOT, 'examples', 'demo-fallida'), ['package.json', 'server.js']);
    expect(bad.code, bad.out).toBe(5);
    const after = await vm.sh('readlink /srv/apps/demo-fallida/qa/current');
    expect(after.out).toBe(before.out);
    const h = await vm.sh(`curl -sk -o /dev/null -w "%{http_code}" https://fallida.${ip}.sslip.io/health`);
    expect(h.out.trim()).toBe('200');
  }, 600_000);

  it('dos deploys simultáneos al mismo entorno no se pisan', async () => {
    const dir = path.join(ROOT, 'examples', 'demo-api');
    const files = ['package.json', 'package-lock.json', 'server.js', 'migrations'];
    const [a, b] = await Promise.all([gate('standard', 'deploy demo-api 5555555 qa mi-org/demo-api', dir, files), gate('standard', 'deploy demo-api 6666666 qa mi-org/demo-api', dir, files)]);
    expect([a.code, b.code]).toEqual([0, 0]);
    const s = await vm.sh('jq -r \'.units["demo-api-qa"].deploys[0:2][] | .result\' /var/lib/hangar/state.json');
    expect(s.out.trim().split('\n')).toEqual(['ok', 'ok']);
  }, 900_000);

  it('releases, rollback y promote del proyecto (API antes que la web)', async () => {
    const rel = await vm.hangar('releases', 'demo-api@qa');
    expect(rel.out).toContain('← activa');
    const rb = await vm.hangar('rollback', 'demo-api@qa');
    expect(rb.code, rb.out + rb.err).toBe(0);
    const api = await gate('standard', 'deploy demo-proyecto/api 7777777 qa mi-org/demo-proyecto', path.join(ROOT, 'examples', 'demo-api'), ['package.json', 'package-lock.json', 'server.js', 'migrations']);
    expect(api.code, api.out).toBe(0);
    const web = await gate('standard', 'deploy demo-proyecto/web 7777777 qa mi-org/demo-proyecto', path.join(ROOT, 'examples', 'demo-web-prebuilt', 'www'));
    expect(web.code, web.out).toBe(0);
    const p = await vm.hangar('promote', 'demo-proyecto', '--from', 'qa', '--to', 'demo');
    expect(p.code, p.out + p.err).toBe(0);
    expect(p.out.indexOf('demo-proyecto/api@demo')).toBeLessThan(p.out.indexOf('demo-proyecto/web@demo'));
    const cfg = await vm.sh(`curl -sk https://demo.proyecto.${ip}.sslip.io/assets/config.json`);
    expect(cfg.out).toContain(`https://demo-api.proyecto.${ip}.sslip.io`);
  }, 900_000);
});

async function streamToBuffers(stream: AsyncIterable<Uint8Array> | NodeJS.ReadableStream): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Uint8Array>) out.push(Buffer.from(chunk));
  return out;
}
