/**
 * M5 – Migraciones y datos. Listo cuando: una migración fallida deja la versión activa funcionando
 * y avisa con el comando de restauración; un clon de prod a qa queda anonimizado; y demo vuelve a
 * sus datos de ejemplo cada noche (se prueba con `db reset --scheduled`, lo mismo que corre cron).
 */
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { create } from 'tar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasMultipass, ROOT, Vm } from './helpers';

const KEYS = path.join(ROOT, 'dev', 'keys');
const API_FILES = ['package.json', 'package-lock.json', 'server.js', 'migrations', 'scripts'];

describe.skipIf(!hasMultipass || !existsSync(path.join(KEYS, 'deploy-protected')))('M5: migraciones y datos', () => {
  const vm = new Vm(process.env.HANGAR_VM_NAME ?? 'hangar');
  let ip = '';
  let broken = '';

  async function gate(scope: 'standard' | 'protected', request: string, dir: string) {
    const chunks: Buffer[] = [];
    for await (const c of create({ gzip: true, cwd: dir, portable: true }, API_FILES.filter((f) => existsSync(path.join(dir, f))))) chunks.push(Buffer.from(c));
    const r = await execa('ssh', ['-i', path.join(KEYS, `deploy-${scope}`), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'IdentitiesOnly=yes', `deploy@${ip}`, request], {
      reject: false,
      input: Buffer.concat(chunks),
    });
    return { code: r.exitCode ?? 1, out: `${r.stdout}\n${r.stderr}` };
  }
  const sql = async (q: string) => (await vm.sh(`mysql -N -e ${JSON.stringify(q)}`)).out.trim();

  beforeAll(async () => {
    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) throw new Error('falta el snapshot "instalado" (corre primero la prueba de M2)');
    ip = await vm.ip();
    const text = (await readFile(path.join(ROOT, 'examples', 'registry', 'demo-api.yml'), 'utf8')).replaceAll('{{ip}}', ip);
    await vm.exec(['tee', '/etc/hangar/apps/demo-api.yml'], { sudo: true, input: text });
    expect((await vm.hangar('apply', 'demo-api', '--yes')).code).toBe(0);
    // Copia de demo-api con una migración rota.
    broken = await mkdtemp(path.join(tmpdir(), 'hangar-broken-'));
    await cp(path.join(ROOT, 'examples', 'demo-api'), broken, { recursive: true });
    await cp(path.join(ROOT, 'examples', 'demo-fallida', 'migrations', '001-falla.sql'), path.join(broken, 'migrations', '003-falla.sql'));
  }, 900_000);

  afterAll(async () => {
    if (broken) await rm(broken, { recursive: true, force: true });
  });

  it('el deploy aplica las migraciones con snapshot previo', async () => {
    const r = await gate('standard', 'deploy demo-api 1111111 qa mi-org/demo-api', path.join(ROOT, 'examples', 'demo-api'));
    expect(r.code, r.out).toBe(0);
    expect(await sql('SELECT name FROM demo_qa._hangar_migrations ORDER BY name')).toBe('001-notas.sql\n002-datos.sql');
    expect((await vm.sh('ls /var/backups/hangar/demo-api/qa/snapshots')).out).toContain('pre-');
  }, 600_000);

  it('una migración fallida deja la versión activa y avisa con el comando de restauración', async () => {
    const before = (await vm.sh('readlink /srv/apps/demo-api/qa/current')).out;
    const r = await gate('standard', 'deploy demo-api 2222222 qa mi-org/demo-api', broken);
    expect(r.code).toBe(6);
    expect(r.out).toMatch(/hangar db restore demo-api@qa --snapshot pre-\d{8}-\d{6}-2222222\.sql\.gz/);
    expect((await vm.sh('readlink /srv/apps/demo-api/qa/current')).out).toBe(before);
    const h = await vm.sh(`curl -sk https://qa-demo-api.${ip}.sslip.io/health`);
    expect(h.out).toContain('"ok":true');
  }, 600_000);

  it('un clon de prod a qa queda anonimizado', async () => {
    const r = await gate('protected', 'deploy demo-api 3333333 main mi-org/demo-api', path.join(ROOT, 'examples', 'demo-api'));
    expect(r.code, r.out).toBe(0);
    await sql("INSERT INTO demo.notas (texto) VALUES ('Juan Pérez, 12.345.678-9')");
    const c = await vm.hangar('db', 'clone', 'demo-api', '--from', 'prod', '--to', 'qa', '--yes');
    expect(c.code, c.out + c.err).toBe(0);
    const texts = await sql('SELECT texto FROM demo_qa.notas');
    expect(texts).not.toContain('Juan');
    expect(texts).toContain('nota anonimizada');
  }, 600_000);

  it('demo vuelve a sus datos de ejemplo con el reset programado', async () => {
    const p = await vm.hangar('promote', 'demo-api', '--from', 'qa', '--to', 'demo');
    expect(p.code, p.out + p.err).toBe(0);
    await sql("INSERT INTO demo_demo.notas (texto) VALUES ('cambio de un usuario')");
    const r = await vm.hangar('db', 'reset', '--scheduled');
    expect(r.code, r.out + r.err).toBe(0);
    const texts = await sql('SELECT texto FROM demo_demo.notas ORDER BY id');
    expect(texts).not.toContain('cambio de un usuario');
    expect(texts).toContain('ejemplo 1');
    expect((await vm.sh('grep "db reset --scheduled" /etc/cron.d/hangar')).code).toBe(0);
  }, 600_000);
});
