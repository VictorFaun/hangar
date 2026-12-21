import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { readAudit } from '../src/audit';
import { runDoctor, installChecks } from '../src/doctor';
import { ForbiddenError } from '../src/errors';
import { applySecurity, listSecurity, publicPorts, setSecurity } from '../src/security';
import { loadConfig } from '../src/config/load';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

const SERVER = (admin = 'ubuntu', extra = '') => `schema_version: 1
server:
  name: vps1
  admin_user: ${admin}
  email: a@example.com
  timezone: UTC
${extra}`;

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPrueba usuario@pc\n';

interface Setup {
  admin?: string;
  adminKeys?: boolean;
  rootKeys?: boolean;
  /** sshd -T de hoy: root y contraseña. */
  root?: string;
  password?: string;
  ufw?: boolean;
  extra?: string;
  others?: string[];
  /** fail2ban y unattended-upgrades instalados (por defecto sí). */
  packages?: boolean;
  /** 01-hangar.conf de una versión anterior. */
  dropin?: string;
}

async function server(o: Setup = {}): Promise<TestEnv> {
  const t = await testEnv();
  const admin = o.admin ?? 'ubuntu';
  await t.put('etc/hangar/server.yml', SERVER(admin, o.extra));
  const others = o.others ?? [];
  await t.put(
    'etc/passwd',
    [
      'root:x:0:0:root:/root:/bin/bash',
      'ubuntu:x:1000:1000::/home/ubuntu:/bin/bash',
      'hangar-apps:x:998:998::/home/hangar-apps:/bin/bash',
      'hangar-deploy:x:997:997::/home/hangar-deploy:/bin/bash',
      ...others.map((u, i) => `${u}:x:${1001 + i}:${1001 + i}::/home/${u}:/bin/bash`),
      'nobody:x:65534:65534::/nonexistent:/usr/sbin/nologin',
      '',
    ].join('\n'),
  );
  await t.put('etc/shadow', ['root:$6$hash:1::::::', 'ubuntu:$6$hash:1::::::', 'hangar-apps:!:1::::::', ...others.map((u) => `${u}:$6$h:1::::::`), ''].join('\n'));
  if (o.adminKeys) await t.put(admin === 'root' ? 'root/.ssh/authorized_keys' : `home/${admin}/.ssh/authorized_keys`, KEY);
  if (o.rootKeys) await t.put('root/.ssh/authorized_keys', KEY);
  if (o.packages !== false) {
    await t.put('etc/fail2ban/jail.d/hangar.conf', '');
    await t.put('usr/bin/unattended-upgrade', '');
  }
  if (o.dropin) await t.put('etc/ssh/sshd_config.d/01-hangar.conf', o.dropin);
  await t.put('etc/default/ufw', 'DEFAULT_INPUT_POLICY="DROP"\nDEFAULT_OUTPUT_POLICY="ACCEPT"\n');
  await t.put('etc/apt/apt.conf.d/20auto-upgrades', 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n');
  t.runner.on('sshd -T', { stdout: `port 22\npermitrootlogin ${o.root ?? 'yes'}\npasswordauthentication ${o.password ?? 'yes'}\nmaxauthtries 6\n` });
  t.runner.on('ufw status', { stdout: o.ufw === false ? 'Status: inactive\n' : 'Status: active\n\nTo Action From\n22/tcp ALLOW Anywhere\n80/tcp ALLOW Anywhere\n443/tcp ALLOW Anywhere\n' });
  return t;
}

const dropin = (t: TestEnv) => readFile(t.sys.paths.sshDropin, 'utf8').catch(() => undefined);

describe('medidas de seguridad (D-112, D-113)', () => {
  it('sin elegir nada no se toca ninguna: se recomiendan las inactivas', async () => {
    env = await server({ ufw: false, packages: false });
    await env.put('etc/apt/apt.conf.d/20auto-upgrades', 'APT::Periodic::Unattended-Upgrade "0";\n');
    env.runner.on('systemctl is-active --quiet fail2ban', { exitCode: 3 });
    env.runner.on('systemctl is-enabled --quiet fail2ban', { exitCode: 1 });
    const st = await listSecurity(env.sys);
    const keysOnly = st.measures.find((m) => m.id === 'ssh_keys_only')!;
    expect(keysOnly).toMatchObject({ setting: 'default', active: false, recommended: true, command: 'sudo hangar security set ssh_keys_only on' });
    expect(keysOnly.note).toContain('agrega tu llave pública');
    expect(st.measures.find((m) => m.id === 'fail2ban')).toMatchObject({ recommended: true, note: 'Al activarla se instala fail2ban.' });

    const before = env.runner.commands().length;
    const r = await applySecurity(env.sys, (await loadConfig(env.sys.paths)).server);
    expect(r.changed).toBe(false);
    expect(await dropin(env)).toBeUndefined();
    const ran = env.runner.commands().slice(before);
    expect(ran.filter((c) => /^(ufw (allow|default|--force|disable)|systemctl (enable|start|disable|reload)|apt-get)/.test(c))).toEqual([]);
    expect(await readFile(env.sys.paths.autoUpgrades, 'utf8')).toContain('"0"');
    expect(env.logs.join('\n')).toContain('Medidas de seguridad recomendadas sin activar');

    const check = await setSecurity(env.sys, 'ssh_keys_only', 'on', { check: true });
    expect(check.blocked).toContain('ubuntu no tiene llave SSH');
    await expect(setSecurity(env.sys, 'ssh_keys_only', 'on', { yes: true })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).not.toContain('security');
  });

  it('lo que activas está activo en el servidor; las activas sin elegir no se recomiendan', async () => {
    env = await server({ root: 'no', password: 'no' });
    const st = await listSecurity(env.sys);
    expect(st.measures.find((m) => m.id === 'firewall')).toMatchObject({ active: true, setting: 'default', recommended: false, command: 'sudo hangar security set firewall off' });
    expect(st.measures.find((m) => m.id === 'ssh_max_tries')).toMatchObject({ active: false, recommended: true });
  });

  it('el 01-hangar.conf de una versión anterior se conserva en lo que no se eligió', async () => {
    const old = '# Generado por hangar: no editar.\nPermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nMaxAuthTries 3\n';
    env = await server({ adminKeys: true, root: 'no', password: 'no', dropin: old });
    env.runner.on('sshd -T', { stdout: 'port 22\npermitrootlogin no\npasswordauthentication no\nmaxauthtries 3\n' });
    await applySecurity(env.sys, (await loadConfig(env.sys.paths)).server);
    const kept = (await dropin(env))!;
    expect(kept).toContain('PermitRootLogin no');
    expect(kept).toContain('PasswordAuthentication no');
    expect(kept).toContain('MaxAuthTries 3');

    const r = await setSecurity(env.sys, 'ssh_max_tries', 'off', { yes: true });
    expect(r.active_after).toBe(false);
    const text = (await dropin(env))!;
    expect(text).toContain('PermitRootLogin no');
    expect(text).toContain('PasswordAuthentication no');
    expect(text).not.toContain('MaxAuthTries');
  });

  it('cuentas que entran con contraseña: activar solo con llave avisa y pide confirmar', async () => {
    env = await server({ adminKeys: true, root: 'no', others: ['legacy'] });
    expect((await listSecurity(env.sys)).measures.find((m) => m.id === 'ssh_keys_only')!.note).toContain('legacy');
    const check = await setSecurity(env.sys, 'ssh_keys_only', 'on', { check: true });
    expect(check.warnings.join(' ')).toContain('legacy');
    expect(check.warnings.join(' ')).toContain('WinSCP');
    expect(check.confirm).toBe('vps1');
    await expect(setSecurity(env.sys, 'ssh_keys_only', 'on')).rejects.toThrow(/Confirma con --yes/);
    const r = await setSecurity(env.sys, 'ssh_keys_only', 'on', { yes: true });
    expect(r).toMatchObject({ applied: true, active_after: true });
    const text = await dropin(env);
    expect(text).toContain('PasswordAuthentication no');
    expect(text).not.toContain('PermitRootLogin');
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toMatch(/security:\n {2}ssh_keys_only: true/);
    expect((await readAudit(env.sys, { command: 'security set' })).map((a) => a.args)).toEqual([{ measure: 'ssh_keys_only', value: 'on' }]);
    expect(env.runner.commands()).toContain('sshd -t');
    expect(env.runner.commands()).toContain('systemctl reload ssh');
  });

  it('activar root sin contraseña avisa que root deja de entrar; con root como admin sin llave no se puede', async () => {
    env = await server({ adminKeys: true });
    const check = await setSecurity(env.sys, 'ssh_root_key_only', 'on', { check: true });
    expect(check.warnings.join(' ')).toContain('root entra hoy por SSH con contraseña: dejará de poder hacerlo');
    expect(check.blocked).toBeUndefined();
    await env.cleanup();

    env = await server({ admin: 'root' });
    const r = await setSecurity(env.sys, 'ssh_root_key_only', 'on', { check: true });
    expect(r.blocked).toContain('root es el admin');
  });

  it('si sshd -t rechaza la configuración, deja SSH y server.yml como estaban', async () => {
    env = await server({ adminKeys: true, root: 'no', password: 'no' });
    env.runner.on('sshd -t', { exitCode: 255, stderr: 'línea inválida' });
    const before = await readFile(env.sys.paths.serverYml, 'utf8');
    await expect(setSecurity(env.sys, 'ssh_max_tries', 'on', { yes: true })).rejects.toThrow(/sshd -t rechazó/);
    expect(await dropin(env)).toBeUndefined();
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toBe(before);
    expect(env.runner.commands()).not.toContain('systemctl reload ssh');
  });

  it('firewall: al activarlo deja abiertos los puertos en uso salvo MySQL; apagarlo pide confirmar', async () => {
    env = await server({ ufw: false });
    env.runner.on('ss -Hltn', {
      stdout: ['LISTEN 0 511 0.0.0.0:80 0.0.0.0:*', 'LISTEN 0 511 0.0.0.0:3000 0.0.0.0:*', 'LISTEN 0 70 *:3306 *:*', 'LISTEN 0 511 127.0.0.1:5000 0.0.0.0:*', 'LISTEN 0 4096 [::1]:6000 [::]:*'].join('\n'),
    });
    env.runner.on('ss -Hlun', { stdout: 'UNCONN 0 0 0.0.0.0:51820 0.0.0.0:*\nUNCONN 0 0 10.0.0.5%eth0:68 0.0.0.0:*\n' });
    const on = await setSecurity(env.sys, 'firewall', 'on', { check: true });
    expect(on.actions.join(' ')).toContain('22/tcp, 80/tcp, 443/tcp, 3000/tcp, 51820/udp');
    expect(on.warnings.join(' ')).toContain('MySQL escucha en el puerto 3306');
    await setSecurity(env.sys, 'firewall', 'on', { yes: true });
    expect(env.runner.commands()).toEqual(expect.arrayContaining(['ufw allow 3000/tcp', 'ufw allow 51820/udp', 'ufw --force enable']));
    expect(env.runner.commands()).not.toContain('ufw allow 3306/tcp');
    await env.cleanup();

    env = await server();
    await expect(setSecurity(env.sys, 'firewall', 'off')).rejects.toThrow(/expuesto a internet/);
    await setSecurity(env.sys, 'firewall', 'off', { yes: true });
    expect(env.runner.commands()).toContain('ufw disable');
    env.runner.on('ufw status', { stdout: 'Status: inactive\n' });
    const doctor = await runDoctor(env.sys, [installChecks]);
    const sec = doctor.checks.find((c) => c.id === 'security')!;
    expect(sec.message).toContain('Apagadas a propósito: firewall (ufw)');
    expect(sec.message).not.toMatch(/activar[^.]*firewall/);
  });

  it('fail2ban y actualizaciones automáticas: activarlas instala el paquete si falta', async () => {
    env = await server({ packages: false });
    env.runner.on('systemctl is-active --quiet fail2ban', { exitCode: 3 });
    env.runner.on('systemctl is-enabled --quiet fail2ban', { exitCode: 1 });
    const check = await setSecurity(env.sys, 'fail2ban', 'on', { check: true });
    expect(check.actions[0]).toContain('Instala fail2ban');
    await setSecurity(env.sys, 'fail2ban', 'on');
    await setSecurity(env.sys, 'auto_updates', 'on');
    expect(env.runner.commands()).toEqual(
      expect.arrayContaining([
        'apt-get install -y --no-install-recommends fail2ban',
        'systemctl enable fail2ban',
        'systemctl restart fail2ban',
        'apt-get install -y --no-install-recommends unattended-upgrades',
      ]),
    );
    expect(await readFile(env.sys.paths.autoUpgrades, 'utf8')).toContain('Unattended-Upgrade "1"');
    await env.cleanup();

    env = await server();
    await setSecurity(env.sys, 'fail2ban', 'off', { yes: true });
    expect(env.runner.commands()).toContain('systemctl disable --now fail2ban');
    await setSecurity(env.sys, 'auto_updates', 'off', { yes: true });
    expect(await readFile(env.sys.paths.autoUpgrades, 'utf8')).toContain('Unattended-Upgrade "0"');
    expect(await readFile(env.sys.paths.serverYml, 'utf8')).toMatch(/fail2ban: false\n {2}auto_updates: false/);
  });

  it('doctor: recomienda las inactivas sin elegir y marca error si una activada no funciona', async () => {
    env = await server({ ufw: false, extra: 'security:\n  firewall: true\n' });
    const doctor = await runDoctor(env.sys, [installChecks]);
    expect(doctor.checks.find((c) => c.id === 'security-firewall')).toMatchObject({ level: 'error' });
    const sec = doctor.checks.find((c) => c.id === 'security')!;
    expect(sec.level).toBe('warning');
    expect(sec.message).toContain('se recomienda activar entrar por ssh solo con llave');
    expect(sec.message).toContain('sudo hangar security');
  });

  it('valida medida y valor, y --dry-run no escribe', async () => {
    env = await server({ adminKeys: true, root: 'no', extra: 'security:\n  ssh_keys_only: true\n' });
    await expect(setSecurity(env.sys, 'ssh', 'on')).rejects.toThrow(/medida desconocida/);
    await expect(setSecurity(env.sys, 'firewall', 'auto')).rejects.toThrow(/on u off/);
    const dry = { ...env.sys, dryRun: true };
    await applySecurity(dry, (await loadConfig(env.sys.paths)).server);
    expect(await dropin(env)).toBeUndefined();
    expect(env.logs.join('\n')).toContain('PasswordAuthentication no');
  });

  it('publicPorts ignora loopback y quita la interfaz', () => {
    expect(publicPorts('LISTEN 0 1 0.0.0.0:22 x\nLISTEN 0 1 127.0.0.53%lo:53 x\nLISTEN 0 1 [::]:443 x\nLISTEN 0 1 [::ffff:127.0.0.1]:9 x\nLISTEN 0 1 10.1.1.1%eth0:8080 x')).toEqual([22, 443, 8080]);
  });
});
