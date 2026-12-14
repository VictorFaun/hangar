/**
 * M6 – Nginx avanzado. Listo cuando: una subida de 150 MB pasa en /api/archivos y falla con 413 en
 * otra ruta, un snippet con error no deja Nginx caído, y basic-auth protege un entorno.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { create } from 'tar';
import { beforeAll, describe, expect, it } from 'vitest';
import { hasMultipass, ROOT, Vm } from './helpers';

const KEYS = path.join(ROOT, 'dev', 'keys');
/** Agrega opciones al bloque nginx de qa (el único del registro de ejemplo). */
const qaNginx = (extra: string) => (text: string) => text.replace('    nginx:\n', `    nginx:\n${extra}`);
const API_FILES = ['package.json', 'package-lock.json', 'server.js', 'migrations', 'scripts'];

describe.skipIf(!hasMultipass || !existsSync(path.join(KEYS, 'deploy-standard')))('M6: nginx avanzado', () => {
  const vm = new Vm(process.env.HANGAR_VM_NAME ?? 'hangar');
  let ip = '';
  let host = '';

  async function deployQa() {
    const chunks: Buffer[] = [];
    for await (const c of create({ gzip: true, cwd: path.join(ROOT, 'examples', 'demo-api'), portable: true }, API_FILES)) chunks.push(Buffer.from(c));
    const r = await execa(
      'ssh',
      ['-i', path.join(KEYS, 'deploy-standard'), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'IdentitiesOnly=yes', `deploy@${ip}`, 'deploy demo-api 6666666 qa mi-org/demo-api'],
      { reject: false, input: Buffer.concat(chunks) },
    );
    expect(r.exitCode, String(r.stdout) + String(r.stderr)).toBe(0);
  }

  /** Código HTTP de un POST de `mb` megabytes, hecho desde la misma VM. */
  async function upload(route: string, mb: number, auth = ''): Promise<string> {
    const r = await vm.sh(
      `head -c ${mb}M /dev/zero > /tmp/subida.bin && curl -sk -o /dev/null -w '%{http_code}' ${auth ? `-u '${auth}'` : ''} --data-binary @/tmp/subida.bin https://${host}${route}`,
    );
    return r.out.trim();
  }

  async function writeRegistry(transform: (text: string) => string = (t) => t) {
    const text = transform((await readFile(path.join(ROOT, 'examples', 'registry', 'demo-api.yml'), 'utf8')).replaceAll('{{ip}}', ip));
    await vm.exec(['tee', '/etc/hangar/apps/demo-api.yml'], { sudo: true, input: text });
  }

  beforeAll(async () => {
    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) throw new Error('falta el snapshot "instalado" (corre primero la prueba de M2)');
    ip = await vm.ip();
    host = `qa-demo-api.${ip}.sslip.io`;
    await writeRegistry();
    const a = await vm.hangar('apply', 'demo-api@qa', '--yes');
    expect(a.code, a.out + a.err).toBe(0);
    await deployQa();
  }, 900_000);

  it('150 MB pasan en /api/archivos y la misma subida en otra ruta da 413', async () => {
    expect(await upload('/api/archivos', 150)).toBe('200');
    expect(await upload('/api/otra', 150)).toBe('413');
  }, 300_000);

  it('un snippet extra con error no se activa y Nginx sigue sirviendo', async () => {
    await vm.exec(['tee', '/etc/hangar/nginx/demo-extra.conf'], { sudo: true, input: 'esto no es nginx;\n' });
    await writeRegistry(qaNginx('      extra: demo-extra.conf\n'));
    const bad = await vm.hangar('apply', 'demo-api@qa', '--yes');
    expect(bad.code).not.toBe(0);
    expect(bad.out + bad.err).toContain('esto');
    expect((await vm.sh('sudo nginx -t -q && systemctl is-active nginx')).out.trim()).toBe('active');
    expect((await vm.sh(`curl -sk https://${host}/health`)).out).toContain('"ok":true');
    expect((await vm.sh('sudo test -e /etc/hangar/snippets/extra/demo-api-qa.conf && echo si || echo no')).out.trim()).toBe('no');

    await vm.exec(['tee', '/etc/hangar/nginx/demo-extra.conf'], { sudo: true, input: 'location = /extra-ping { return 200 "extra-ok"; }\n' });
    const good = await vm.hangar('apply', 'demo-api@qa', '--yes');
    expect(good.code, good.out + good.err).toBe(0);
    expect((await vm.sh(`curl -sk https://${host}/extra-ping`)).out).toBe('extra-ok');
  }, 300_000);

  it('basic_auth pide usuario y acepta el creado con basic-auth set', async () => {
    await writeRegistry(qaNginx('      basic_auth: true\n'));
    const a = await vm.hangar('apply', 'demo-api@qa', '--yes');
    expect(a.code, a.out + a.err).toBe(0);
    const set = await vm.exec(['hangar', 'basic-auth', 'set', 'demo-api@qa', 'cliente', '--password-stdin'], { sudo: true, input: 'clave-de-prueba-qa\n' });
    expect(set.code, set.out + set.err).toBe(0);
    const code = (auth: string) => vm.sh(`curl -sk -o /dev/null -w '%{http_code}' ${auth} https://${host}/`).then((r) => r.out.trim());
    expect(await code('')).toBe('401');
    expect(await code("-u 'cliente:otra'")).toBe('401');
    expect(await code("-u 'cliente:clave-de-prueba-qa'")).toBe('200');
    const rm = await vm.hangar('basic-auth', 'remove', 'demo-api@qa', 'cliente');
    expect(rm.code, rm.out + rm.err).toBe(0);
    expect(await code("-u 'cliente:clave-de-prueba-qa'")).toBe('401');
  }, 300_000);
});
