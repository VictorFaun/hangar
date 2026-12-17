/**
 * M8 – Operación y mantenimiento. Listo cuando: se recupera un servidor completo en una VM nueva
 * solo con el repo infra-<servidor> y la copia externa; un self-update entre dos versiones locales
 * con una migración de configuración funciona sin reiniciar apps; y un self-update a una versión
 * con un error a propósito vuelve sola a la anterior.
 *
 * Usa la VM de siempre ("hangar", desde el snapshot "instalado") y una segunda VM nueva
 * ("hangar-m8b") para la recuperación. El repo infra vive en la primera VM (usuario git por SSH)
 * y la copia externa es un remoto rclone crypt local que se copia a la segunda VM.
 */
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { create } from 'tar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasSecondTarget, hasTarget, keyFile, ROOT, Vm } from './helpers';

const VM_NAME = process.env.HANGAR_VM_NAME ?? 'hangar';
const API_FILES = ['package.json', 'package-lock.json', 'server.js', 'migrations', 'scripts'];
/** Versiones de prueba: mayores que cualquier versión real del repo. */
const V_MIGRATION = '99.0.0';
const V_BROKEN = '99.1.0';
const RELEASES = path.join(ROOT, 'dist', 'releases');

async function node(script: string, env: Record<string, string> = {}): Promise<void> {
  const r = await execa(process.execPath, [path.join(ROOT, 'dev', script)], { cwd: ROOT, env, reject: false, all: true });
  if (r.exitCode !== 0) throw new Error(`${script} falló:\n${String(r.all)}`);
}

/** Compila y empaqueta una versión de prueba en dist/releases. */
async function buildVersion(version: string, env: Record<string, string> = {}): Promise<void> {
  await node('build.mjs', { HANGAR_BUILD_VERSION: version, ...env });
  await node('package.mjs', { HANGAR_BUILD_VERSION: version, ...env });
}

describe.skipIf(!hasTarget || !existsSync(keyFile(VM_NAME, 'standard')))('M8: operación y mantenimiento', () => {
  const vm = new Vm(VM_NAME);
  const vm2 = new Vm(process.env.HANGAR_VM2_NAME ?? 'hangar-m8b');
  let ip = '';
  let host = '';
  let base = '';

  async function deployQa(target: Vm, targetIp: string, commit: string) {
    const chunks: Buffer[] = [];
    for await (const c of create({ gzip: true, cwd: path.join(ROOT, 'examples', 'demo-api'), portable: true }, API_FILES)) chunks.push(Buffer.from(c));
    const r = await execa(
      'ssh',
      ['-i', keyFile(target.name, 'standard'), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'IdentitiesOnly=yes', `deploy@${targetIp}`, `deploy demo-api ${commit} qa mi-org/demo-api`],
      { reject: false, input: Buffer.concat(chunks) },
    );
    expect(r.exitCode, String(r.stdout) + String(r.stderr)).toBe(0);
  }

  const appPids = () => vm.sh('pgrep -f "[/]srv/apps/demo-api/qa/" | sort | tr "\\n" " "').then((r) => r.out.trim());
  const notes = (target: Vm, h: string) => target.sh(`curl -sk https://${h}/`).then((r) => (JSON.parse(r.out) as { notas: number | null }).notas);
  const activeVersion = async () => (JSON.parse((await vm.hangar('version', '--json')).out) as { active: string }).active;

  beforeAll(async () => {
    base = (JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
    // Primero las versiones de prueba (la última build deja dist/ como estaba).
    await buildVersion(V_MIGRATION, { HANGAR_EXAMPLE_MIGRATION: '1' });
    await buildVersion(V_BROKEN, { HANGAR_PACKAGE_BROKEN: '1' });
    await node('build.mjs');

    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) throw new Error('falta el snapshot "instalado" (corre primero la prueba de M2)');
    ip = await vm.ip();
    host = `qa-demo-api.${ip}.sslip.io`;
    // qa con backups diarios: fuera de prod vienen apagados (especificación 3) y la recuperación
    // debe traer la base desde la copia externa.
    const registry = (await readFile(path.join(ROOT, 'examples', 'registry', 'demo-api.yml'), 'utf8'))
      .replaceAll('{{ip}}', ip)
      .replace('    database: demo_qa\n', '    database: demo_qa\n    backups:\n      daily: true\n');
    expect(registry).toContain('      daily: true');
    await vm.exec(['tee', '/etc/hangar/apps/demo-api.yml'], { sudo: true, input: registry });
    const a = await vm.hangar('apply', 'demo-api@qa', '--yes');
    expect(a.code, a.out + a.err).toBe(0);
    await deployQa(vm, ip, '8888888');
    // Un dato propio que solo puede volver desde la copia externa.
    const ins = await vm.sh("mysql demo_qa -e \"INSERT INTO notas (texto) VALUES ('dato de m8')\"");
    expect(ins.code, ins.err).toBe(0);
    expect(await notes(vm, host)).toBe(2);
  }, 1_800_000);

  afterAll(async () => {
    for (const v of [V_MIGRATION, V_BROKEN]) await rm(path.join(RELEASES, `hangar-${v}.tar.gz`), { force: true });
    const sums = path.join(RELEASES, 'SHA256SUMS');
    const text = await readFile(sums, 'utf8').catch(() => undefined);
    if (text !== undefined) await writeFile(sums, text.split('\n').filter((l) => l && !l.includes(`-${V_MIGRATION}.`) && !l.includes(`-${V_BROKEN}.`)).join('\n') + '\n');
    if (!process.env.HANGAR_KEEP_VM) await vm2.destroy();
  }, 600_000);

  it('module enable|disable demo: corre solo su parte del instalador y no borra datos', async () => {
    const on = await vm.hangar('module', 'enable', 'demo');
    expect(on.code, on.out + on.err).toBe(0);
    expect((await vm.sh('cat /var/lib/hangar/modules/demo/enabled')).out.trim()).toBe('demo');
    expect((await vm.sh('grep -A3 "^modules:" /etc/hangar/server.yml')).out).toContain('demo: true');
    const off = await vm.hangar('module', 'disable', 'demo');
    expect(off.code, off.out + off.err).toBe(0);
    expect((await vm.sh('test -f /var/lib/hangar/modules/demo/enabled && echo si')).out.trim()).toBe('si');
    expect((await vm.hangar('module', 'enable', 'no-existe')).code).not.toBe(0);
  }, 600_000);

  it('status, logs y doctor responden', async () => {
    const st = await vm.hangar('status');
    expect(st.code, st.out + st.err).toBe(0);
    expect(st.out).toContain('demo-api');
    const logs = await vm.hangar('logs', 'demo-api@qa', '--lines', '5');
    expect(logs.code, logs.out + logs.err).toBe(0);
    const doc = await vm.hangar('doctor', '--json');
    expect(() => JSON.parse(doc.out)).not.toThrow();
  }, 300_000);

  it(`self-update a ${V_MIGRATION} migra la configuración sin reiniciar apps`, async () => {
    const pids = await appPids();
    expect(pids).not.toBe('');
    const check = await vm.hangar('self-update', V_MIGRATION, '--check');
    expect(check.code, check.out + check.err).toBe(0);
    expect(check.out).toContain('900-ejemplo-puertos');
    expect(await activeVersion()).toBe(base);

    const up = await vm.hangar('self-update', V_MIGRATION);
    expect(up.code, up.out + up.err).toBe(0);
    expect(await activeVersion()).toBe(V_MIGRATION);
    const yml = (await vm.sh('cat /etc/hangar/server.yml')).out;
    expect(yml).toMatch(/^schema_version: 2$/m);
    expect(yml).toContain('# En la VM el usuario de Multipass'); // comentarios conservados
    expect((await vm.sh('jq .schema_version /var/lib/hangar/state.json')).out.trim()).toBe('2');
    expect(await appPids()).toBe(pids);
    expect(await notes(vm, host)).toBe(2);
  }, 1_200_000);

  it(`self-update a ${V_BROKEN} (plantilla rota) vuelve sola a ${V_MIGRATION}`, async () => {
    const pids = await appPids();
    const up = await vm.hangar('self-update', V_BROKEN);
    expect(up.code).not.toBe(0);
    expect(up.out + up.err).toContain(`volvió a ${V_MIGRATION}`);
    expect(await activeVersion()).toBe(V_MIGRATION);
    expect((await vm.sh('nginx -t -q && systemctl is-active nginx')).out.trim()).toBe('active');
    expect((await vm.sh('grep -rl hangar_directiva_invalida /etc/nginx/ || echo limpio')).out.trim()).toBe('limpio');
    expect(await appPids()).toBe(pids);
    expect(await notes(vm, host)).toBe(2);
  }, 1_200_000);

  it(`self-update --rollback vuelve a la versión base y deshace la migración (con --yes)`, async () => {
    const pids = await appPids();
    const ask = await vm.hangar('self-update', '--rollback');
    expect(ask.code).not.toBe(0);
    expect(ask.out + ask.err).toContain('--yes');
    const back = await vm.hangar('self-update', '--rollback', '--yes');
    expect(back.code, back.out + back.err).toBe(0);
    expect(await activeVersion()).toBe(base);
    expect((await vm.sh('cat /etc/hangar/server.yml')).out).toMatch(/^schema_version: 1$/m);
    expect(await appPids()).toBe(pids);
  }, 1_200_000);

  it.skipIf(!hasSecondTarget)('recupera el servidor completo en una VM nueva con el repo infra y la copia externa', async () => {
    // 1) Copia externa: remoto rclone crypt local en la VM original (clave aleatoria, no queda en git).
    const remote = await vm.sh(
      [
        'set -euo pipefail',
        'mkdir -p /var/hangar-remote',
        'P=$(rclone obscure "$(openssl rand -hex 24)")',
        'printf "[dev-local]\\ntype = local\\n\\n[dev-crypt]\\ntype = crypt\\nremote = dev-local:/var/hangar-remote\\npassword = %s\\n" "$P" > /etc/hangar/secrets/rclone.conf',
        'chmod 600 /etc/hangar/secrets/rclone.conf',
      ].join('\n'),
    );
    expect(remote.code, remote.err).toBe(0);
    const bk = await vm.hangar('backup', 'run');
    expect(bk.code, bk.out + bk.err).toBe(0);
    expect((await vm.sh('ls /var/hangar-remote | wc -l')).out.trim()).not.toBe('0');

    // 2) Repo infra: usuario git en la VM original con la llave pública de infra-push.
    const git = await vm.sh(
      [
        'set -euo pipefail',
        'id git >/dev/null 2>&1 || useradd -m -s /usr/bin/git-shell git',
        'K=/etc/hangar/secrets/infra-push.key',
        '[ -f "$K" ] || ssh-keygen -q -t ed25519 -N "" -C infra-push -f "$K"',
        'install -d -m 700 -o git -g git /home/git/.ssh /home/git/infra',
        'install -m 600 -o git -g git "$K.pub" /home/git/.ssh/authorized_keys',
        '[ -d /home/git/infra/infra-dev.git ] || sudo -u git git init -q --bare -b main /home/git/infra/infra-dev.git',
        // Solo en la VM de prueba: el endurecimiento de SSH permite solo al admin y a deploy.
        "sed -i '/^AllowUsers/{/ git$/!s/$/ git/}' /etc/ssh/sshd_config.d/99-hardening.conf",
        'sshd -t && (systemctl reload ssh 2>/dev/null || systemctl reload sshd)',
      ].join('\n'),
    );
    expect(git.code, git.err).toBe(0);
    const repo = `git@${ip}:infra/infra-dev.git`;
    await vm.sh(`grep -q '^infra:' /etc/hangar/server.yml || printf 'infra:\\n  repo: ${repo}\\n' >> /etc/hangar/server.yml`);
    const push = await vm.hangar('config', 'push');
    expect(push.code, push.out + push.err).toBe(0);
    expect((await vm.sh('sudo -u git git -C /home/git/infra/infra-dev.git ls-tree --name-only HEAD')).out).toContain('server.yml');
    expect((await vm.sh('sudo -u git git -C /home/git/infra/infra-dev.git ls-tree -r --name-only HEAD | grep -c "^secrets/" || true')).out.trim()).toBe('0');

    // 3) VM nueva: install --fresh y los secretos que guarda el usuario aparte (clave age, rclone.conf, llave de infra).
    await vm2.fresh();
    const inst = await vm2.install('--fresh');
    expect(inst.code, inst.out + inst.err).toBe(0);
    const ip2 = await vm2.ip();
    const secrets = (await vm.sh('cd /etc/hangar/secrets && tar -czf - backup.age.key rclone.conf infra-push.key | base64 -w0')).out.trim();
    const remoteCopy = (await vm.sh('tar -C /var -czf - hangar-remote | base64 -w0')).out.trim();
    // base64 -i: la salida que trae multipass exec en Windows puede venir con caracteres extra.
    const putSecrets = await vm2.exec(['bash', '-c', 'set -o pipefail; base64 -di | tar -C /etc/hangar/secrets -xzf - && chmod 600 /etc/hangar/secrets/*'], { sudo: true, input: secrets });
    expect(putSecrets.code, putSecrets.err).toBe(0);
    const putRemote = await vm2.exec(['bash', '-c', 'set -o pipefail; base64 -di | tar -C /var -xzf -'], { sudo: true, input: remoteCopy });
    expect(putRemote.code, putRemote.err).toBe(0);

    // 4) Pasos del plan 1.9.
    const cr = await vm2.hangar('config', 'restore', repo, '--yes');
    if (cr.code !== 0) {
      const diag = await vm2.sh(`ssh-keygen -lf /etc/hangar/secrets/infra-push.key; ls -la /etc/hangar/secrets; ssh -v -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /etc/hangar/secrets/infra-push.key -o IdentitiesOnly=yes git@${ip} true 2>&1 | tail -25`);
      expect.fail(`${cr.out}${cr.err}\n--- diagnóstico en ${vm2.name}:\n${diag.out}${diag.err}`);
    }
    // Los dominios sslip.io dependen de la IP: en un VPS real este paso es mover los DNS.
    await vm2.sh(`sed -i 's/${ip.replaceAll('.', '\\.')}/${ip2}/g' /etc/hangar/apps/demo-api.yml`);
    const br = await vm2.hangar('backup', 'restore', '--all', '--yes');
    expect(br.code, br.out + br.err).toBe(0);
    const restoredNotes = await vm2.sh('mysql -N demo_qa -e "SELECT texto FROM notas ORDER BY id"; ls -laR /var/backups/hangar | head -40');
    expect(restoredNotes.out, `${br.out}\n${restoredNotes.err}\n${restoredNotes.out}`).toContain('dato de m8');
    expect((await vm2.sh('test -f /srv/apps/demo-api/qa/shared/.env && echo si')).out.trim()).toBe('si');
    const ap = await vm2.hangar('apply', '--all', '--yes');
    expect(ap.code, ap.out + ap.err).toBe(0);

    // 5) Volver a desplegar (en GitHub: re-ejecutar el último workflow) y comprobar los datos.
    await deployQa(vm2, ip2, '9999999');
    expect(await notes(vm2, `qa-demo-api.${ip2}.sslip.io`)).toBe(2);
  }, 3_600_000);
});
