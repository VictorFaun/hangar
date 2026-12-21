/**
 * Panel (Etapa 2) en el servidor, sin Tailscale conectado: el módulo instala Tailscale, el usuario
 * panel, su regla de sudoers y el servicio. panel-api escucha solo en 127.0.0.1 y llama a hangar
 * por sudo. Un script dentro de la VM hace de navegador: entra con contraseña y TOTP, y prueba las
 * acciones por rol, CSRF, la reautenticación y el rechazo fuera de Tailscale. Lo que necesita
 * Tailscale conectado (vhost, certificado, acceso desde otra máquina) está en docs/pruebas-vps.md.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { create } from 'tar';
import { beforeAll, describe, expect, it } from 'vitest';
import { hasTarget, keyFile, ROOT, Vm } from './helpers';

const VM_NAME = process.env.HANGAR_VM_NAME ?? 'hangar';
const API_FILES = ['package.json', 'package-lock.json', 'server.js', 'migrations', 'scripts'];
const NODE = '/opt/hangar/runtime/current/bin/node';
const HANGAR = '/opt/hangar/current/bin/hangar';

/** Navegador mínimo: cookies a mano, TOTP propio y una IP de Tailscale en X-Forwarded-For. */
const CLIENT = String.raw`
import { createHmac } from 'node:crypto';
const { users } = JSON.parse(process.argv[1]);
const BASE = 'http://127.0.0.1:3900';
const TS_IP = '100.101.102.103';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b32 = (s) => {
  let bits = '';
  for (const c of s.replace(/[\s=]/g, '').toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
};
const counter = () => Math.floor(Date.now() / 30000);
const code = (secret, c) => {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(c));
  const h = createHmac('sha1', b32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
};
const used = {};
/** Un código que el usuario no haya usado (el panel rechaza repetir uno). */
async function freshCode(user) {
  while (used[user] !== undefined && counter() <= used[user]) await sleep(1000);
  used[user] = counter();
  return code(users[user].secret, used[user]);
}
async function call(method, url, { jar = {}, body, csrf, ip = TS_IP, site } = {}) {
  const headers = { 'x-forwarded-for': ip };
  const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  if (site) headers['sec-fetch-site'] = site;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    const v = pair.slice(i + 1);
    if (v) jar[pair.slice(0, i)] = v;
    else delete jar[pair.slice(0, i)];
  }
  const text = await res.text();
  return { status: res.status, body: text.slice(0, 20000) };
}
async function login(user) {
  const jar = {};
  const a = await call('POST', '/api/auth/login', { jar, body: { username: user, password: users[user].password } });
  const b = await call('POST', '/api/auth/totp', { jar, body: { code: await freshCode(user) } });
  let csrf = '';
  try { csrf = JSON.parse(b.body).csrf ?? ''; } catch {}
  return { jar, csrf, status: [a.status, b.status] };
}

const r = {};
r.outside = await call('GET', '/api/apps', { ip: '203.0.113.9' });
r.noSession = await call('GET', '/api/apps');
const wrong = {};
await call('POST', '/api/auth/login', { jar: wrong, body: { username: 'admin1', password: 'no-es-la-clave-1' } }).then((x) => (r.badPassword = x));

const admin = await login('admin1');
r.adminLogin = admin.status;
r.apps = await call('GET', '/api/apps', { jar: admin.jar });
r.system = await call('GET', '/api/system', { jar: admin.jar });
r.noCsrf = await call('POST', '/api/apps/demo-api/qa/restart', { jar: admin.jar });
r.crossSite = await call('POST', '/api/apps/demo-api/qa/restart', { jar: admin.jar, csrf: admin.csrf, site: 'cross-site' });
r.restart = await call('POST', '/api/apps/demo-api/qa/restart', { jar: admin.jar, csrf: admin.csrf, site: 'same-origin' });
const VAR = '/api/apps/demo-api/qa/vars/PRUEBA_PANEL';
r.setBefore = await call('PUT', VAR, { jar: admin.jar, csrf: admin.csrf, body: { value: 'hola' } });
r.reauth = await call('POST', '/api/auth/reauth', { jar: admin.jar, csrf: admin.csrf, body: { code: await freshCode('admin1') } });
r.set = await call('PUT', VAR, { jar: admin.jar, csrf: admin.csrf, body: { value: 'hola' } });
r.vars = await call('GET', '/api/apps/demo-api/qa/vars', { jar: admin.jar });
r.unset = await call('DELETE', VAR, { jar: admin.jar, csrf: admin.csrf });
r.users = await call('GET', '/api/users', { jar: admin.jar });
r.userAdd = await call('POST', '/api/users', { jar: admin.jar, csrf: admin.csrf, body: { username: 'temporal1', role: 'lector', password: 'clave-de-prueba-temporal' } });
r.userRemove = await call('DELETE', '/api/users/temporal1', { jar: admin.jar, csrf: admin.csrf });
r.userSelf = await call('DELETE', '/api/users/admin1', { jar: admin.jar, csrf: admin.csrf });

const lector = await login('lector1');
r.lectorLogin = lector.status;
r.lectorApps = await call('GET', '/api/apps', { jar: lector.jar });
r.lectorRestart = await call('POST', '/api/apps/demo-api/qa/restart', { jar: lector.jar, csrf: lector.csrf });
r.lectorAccess = await call('GET', '/api/access', { jar: lector.jar });
r.lectorUsers = await call('GET', '/api/users', { jar: lector.jar });

r.access = await call('GET', '/api/access?limit=50', { jar: admin.jar });
r.logout = await call('POST', '/api/auth/logout', { jar: admin.jar, csrf: admin.csrf });
r.afterLogout = await call('GET', '/api/apps', { jar: admin.jar });
process.stdout.write(JSON.stringify(r));
`;

type Call = { status: number; body: string };

describe.skipIf(!hasTarget || !existsSync(keyFile(VM_NAME, 'standard')))('Panel en el servidor (sin Tailscale conectado)', () => {
  const vm = new Vm(VM_NAME);
  const users: Record<string, { password: string; secret: string }> = {};

  async function gate(request: string, dir: string) {
    const ip = await vm.ip();
    const chunks: Buffer[] = [];
    for await (const c of create({ gzip: true, cwd: dir, portable: true }, API_FILES.filter((f) => existsSync(path.join(dir, f))))) chunks.push(Buffer.from(c));
    const r = await execa('ssh', ['-i', keyFile(VM_NAME, 'standard'), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'IdentitiesOnly=yes', `hangar-deploy@${ip}`, request], {
      reject: false,
      input: Buffer.concat(chunks),
    });
    return { code: r.exitCode ?? 1, out: `${r.stdout}\n${r.stderr}` };
  }

  beforeAll(async () => {
    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) throw new Error('falta el snapshot "instalado" (corre primero la prueba de M2)');
    const ip = await vm.ip();
    const text = (await readFile(path.join(ROOT, 'examples', 'registry', 'demo-api.yml'), 'utf8')).replaceAll('{{ip}}', ip);
    await vm.exec(['tee', '/etc/hangar/apps/demo-api.yml'], { sudo: true, input: text });
    expect((await vm.hangar('apply', 'demo-api', '--yes')).code).toBe(0);
    const d = await gate('deploy demo-api 1111111 qa mi-org/demo-api', path.join(ROOT, 'examples', 'demo-api'));
    expect(d.code, d.out).toBe(0);
  }, 900_000);

  it('el módulo instala Tailscale, el usuario panel, sudoers y el servicio, y avisa que falta conectar Tailscale', async () => {
    const r = await vm.hangar('module', 'enable', 'panel');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out + r.err).toContain('Tailscale no está conectado');
    expect((await vm.sh('command -v tailscale')).code).toBe(0);
    expect((await vm.sh('systemctl is-active hangar-panel')).out.trim()).toBe('active');
    expect((await vm.sh('stat -c %a:%U /etc/sudoers.d/hangar-panel')).out.trim()).toBe('440:root');
    expect((await vm.sh('visudo -c -q')).code).toBe(0);
    // Sin Tailscale conectado no hay vhost: Nginx no publica el panel.
    expect((await vm.sh('test -e /etc/nginx/sites-enabled/hangar-panel.conf')).code).not.toBe(0);
    // Una segunda vez no cambia nada y sigue en verde.
    expect((await vm.hangar('module', 'enable', 'panel')).code).toBe(0);
  }, 600_000);

  it('panel-api escucha solo en 127.0.0.1', async () => {
    let listen = '';
    for (let i = 0; i < 20 && !listen.includes(':3900'); i++) {
      listen = (await vm.sh('ss -Hltn')).out;
      if (!listen.includes(':3900')) await new Promise((r) => setTimeout(r, 1000));
    }
    const lines = listen.split('\n').filter((l) => /:3900\s/.test(l));
    expect(lines.length, listen).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/\s127\.0\.0\.1:3900\s/);
  }, 120_000);

  it('el usuario panel no lee el estado ni los secretos, y por sudo solo corre los comandos permitidos', async () => {
    expect((await vm.sh('sudo -u hangar-panel cat /var/lib/hangar/state.json')).code).not.toBe(0);
    expect((await vm.sh('sudo -u hangar-panel ls /etc/hangar/secrets')).code).not.toBe(0);
    const ok = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} status --json`);
    expect(ok.code, ok.err).toBe(0);
    expect(ok.out).toContain('demo-api');
    for (const forbidden of ['self-update --json', 'module disable panel', 'vars set demo-api@qa X=1 --json', 'status']) {
      const r = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ${forbidden}`);
      expect(r.code, forbidden).not.toBe(0);
    }
    expect((await vm.sh('sudo -u hangar-panel sudo -n /bin/bash -c id')).code).not.toBe(0);
  }, 120_000);

  it('secretos y actualización por sudo: solo lo permitido (D-108, D-109)', async () => {
    const set = await vm.sh(`printf 'ghp_prueba' | sudo -u hangar-panel sudo -n ${HANGAR} secret set github.token --stdin --json`);
    expect(set.code, set.err).toBe(0);
    expect((await vm.sh('sudo stat -c %a /etc/hangar/secrets/github.token')).out.trim()).toBe('600');
    const list = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} secret list --json`);
    expect(list.out).toContain('"set": true');
    expect(list.out).not.toContain('ghp_prueba');
    expect((await vm.sh(`printf x | sudo -u hangar-panel sudo -n ${HANGAR} secret set rclone.conf --stdin --json`)).code).not.toBe(0);
    expect((await vm.sh('sudo grep -c ghp_prueba /var/lib/hangar/audit.log || true')).out.trim()).toBe('0');
    expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} secret unset github.token --json`)).code).toBe(0);
    // self-update: sudo deja --check y --background; hangar rechaza combinarlos con --rollback y versiones no permitidas.
    for (const forbidden of ['self-update 9.9.9 --yes --json', 'self-update --rollback --json']) {
      expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ${forbidden}`)).code, forbidden).not.toBe(0);
    }
    const rollback = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} self-update --rollback --check --json`);
    expect(rollback.code).toBe(2);
    const same = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} self-update 1.0.0 --background --json`);
    expect(same.code).not.toBe(0);
    expect(same.out + same.err).toContain('al día');
    const major = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} self-update 2.0.0 --background --json`);
    expect(major.out + major.err).toContain('versión mayor');
    expect((await vm.sh('systemctl list-units "hangar-self-update-*" --no-legend --plain')).out.trim()).toBe('');
  }, 120_000);

  it('conectar repo e informe por sudo: ci setup, ci keys --yes y report (D-110, D-111)', async () => {
    const setup = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ci setup demo-api --json`);
    expect(setup.code, setup.err).toBe(0);
    expect(setup.out).toContain('HANGAR_WORKFLOW');
    const keys = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ci keys demo-api --yes --json`);
    expect(keys.code, keys.err).toBe(0);
    expect(keys.out).toContain('PRIVATE KEY');
    for (const forbidden of ['ci rotate-keys --yes --json', 'ci keys demo-api --json', 'doctor --alert --json']) {
      expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ${forbidden}`)).code, forbidden).not.toBe(0);
    }
    const report = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} report --json`);
    expect(report.code, report.err).toBe(0);
    const r = JSON.parse(report.out) as { text: string; summary: string; apps: { name: string; own_keys: boolean }[] };
    expect(r.text).toContain('== Apps');
    expect(r.apps.find((a) => a.name === 'demo-api')?.own_keys).toBe(true);
    expect(r.text).not.toContain('PRIVATE KEY');
    // La auditoría anota quién pidió las llaves, sin la llave.
    const audit = (await vm.sh('sudo tail -n 20 /var/lib/hangar/audit.log')).out;
    expect(audit).toContain('"command":"ci keys"');
    expect(audit).not.toContain('PRIVATE KEY');
  }, 120_000);

  it('asistente del workflow por sudo: ci config --stdin guarda ci: y ci setup lo usa (D-116)', async () => {
    const save = await vm.sh(`echo '{"ci":{"test_command":"npm run test:ci"}}' | sudo -u hangar-panel sudo -n ${HANGAR} ci config demo-api --stdin --json`);
    expect(save.code, save.err).toBe(0);
    expect((JSON.parse(save.out) as { effective: { test_command: string } }).effective.test_command).toBe('npm run test:ci');
    const setup = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ci setup demo-api --json`);
    expect(setup.out).toContain('HANGAR_TEST_COMMAND: \\"npm run test:ci\\"');
    const bad = await vm.sh(`echo '{"ci":{"test_command":"echo \${{ secrets.X }}"}}' | sudo -u hangar-panel sudo -n ${HANGAR} ci config demo-api --stdin --json`);
    expect(bad.code).toBe(2);
    expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ci config demo-api --test-command x --json`)).code).not.toBe(0);
    const reset = await vm.sh(`echo '{"ci":{"test_command":null}}' | sudo -u hangar-panel sudo -n ${HANGAR} ci config demo-api --stdin --json`);
    expect(reset.code, reset.err).toBe(0);
    expect((await vm.sh('sudo cat /etc/hangar/apps/demo-api.yml')).out).not.toContain('ci:');
    expect((await vm.sh('sudo tail -n 5 /var/lib/hangar/audit.log')).out).toContain('"command":"ci config"');
  }, 120_000);

  it('seguridad por sudo: list, set --check y set --yes; nada más (D-112, D-113)', async () => {
    const list = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} security list --json`);
    expect(list.code, list.err).toBe(0);
    expect((JSON.parse(list.out) as { measures: unknown[] }).measures).toHaveLength(6);
    const check = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} security set firewall off --check --json`);
    expect(check.code, check.err).toBe(0);
    expect(check.out).toContain('expuesto a internet');
    expect((await vm.sh('ufw status | head -1')).out).toContain('Status: active');
    const set = await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} security set auto_updates off --yes --json`);
    expect(set.code, set.err).toBe(0);
    expect((await vm.sh('cat /etc/apt/apt.conf.d/20auto-upgrades')).out).toContain('Unattended-Upgrade "0"');
    expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} security set auto_updates on --yes --json`)).code).toBe(0);
    expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} security set auto_updates auto --check --json`)).code).not.toBe(0);
    for (const forbidden of ['security apply --json', 'security set firewall off --json', 'security set firewall off --yes']) {
      expect((await vm.sh(`sudo -u hangar-panel sudo -n ${HANGAR} ${forbidden}`)).code, forbidden).not.toBe(0);
    }
    expect((await vm.sh('sudo tail -n 5 /var/lib/hangar/audit.log')).out).toContain('"command":"security set"');
  }, 120_000);

  it('hangar panel user add crea usuarios con 2FA', async () => {
    for (const [name, role] of [['admin1', 'admin'], ['lector1', 'lector']] as const) {
      const password = `clave-de-prueba-${name}-larga`;
      const r = await vm.exec(['hangar', 'panel', 'user', 'add', name, '--role', role, '--password-stdin', '--json'], { sudo: true, input: password });
      expect(r.code, r.out + r.err).toBe(0);
      const { secret } = JSON.parse(r.out) as { secret: string };
      expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
      users[name] = { password, secret };
    }
    // Contraseña corta: rechazada.
    const short = await vm.exec(['hangar', 'panel', 'user', 'add', 'corto', '--password-stdin'], { sudo: true, input: 'corta' });
    expect(short.code).toBe(2);
    expect((await vm.sh('stat -c %a:%U /var/lib/hangar/panel/panel.db')).out.trim()).toMatch(/^600:/);
  }, 120_000);

  it('el panel funciona de punta a punta: login con TOTP, acciones por rol, CSRF, reautenticación y rechazos', async () => {
    expect(Object.keys(users)).toHaveLength(2);
    const run = await vm.exec([NODE, '--input-type=module', '-e', CLIENT, JSON.stringify({ users })], { timeoutMs: 180_000 });
    expect(run.code, run.err).toBe(0);
    const r = JSON.parse(run.out) as Record<string, Call & { [k: string]: unknown }> & { adminLogin: number[]; lectorLogin: number[] };

    expect(r.outside!.status).toBe(403);
    expect(r.outside!.body).toContain('solo responde por Tailscale');
    expect(r.noSession!.status).toBe(401);
    expect(r.badPassword!.status).toBe(401);

    expect(r.adminLogin).toEqual([200, 200]);
    expect(r.apps!.status, r.apps!.body).toBe(200);
    expect(r.apps!.body).toContain('demo-api');
    expect(r.system!.status, r.system!.body).toBe(200);
    expect(r.noCsrf!.status).toBe(403);
    expect(r.crossSite!.status).toBe(403);
    expect(r.restart!.status, r.restart!.body).toBe(200);
    // Cambiar variables (nivel 3) pide el código TOTP otra vez; leerlas no.
    expect(r.setBefore!.status, r.setBefore!.body).toBe(428);
    expect(r.reauth!.status, r.reauth!.body).toBe(200);
    expect(r.set!.status, r.set!.body).toBe(200);
    expect(r.vars!.status, r.vars!.body).toBe(200);
    expect(r.vars!.body).toContain('PRUEBA_PANEL');
    expect(r.unset!.status, r.unset!.body).toBe(200);
    // Usuarios desde el panel (D-114): el QR del 2FA sale del paquete instalado.
    expect(r.users!.status, r.users!.body).toBe(200);
    expect(r.users!.body).toContain('lector1');
    expect(r.userAdd!.status, r.userAdd!.body).toBe(200);
    expect(r.userAdd!.body).toContain('data:image/png;base64,');
    expect(r.userRemove!.status, r.userRemove!.body).toBe(200);
    expect(r.userSelf!.status).toBe(403);

    expect(r.lectorLogin).toEqual([200, 200]);
    expect(r.lectorApps!.status).toBe(200);
    expect(r.lectorRestart!.status).toBe(403);
    expect(r.lectorAccess!.status).toBe(403);
    expect(r.lectorUsers!.status).toBe(403);

    // Accesos → Rechazos: el intento de fuera de Tailscale y el del lector.
    expect(r.access!.status).toBe(200);
    expect(r.access!.body).toContain('fuera-de-red');
    expect(r.access!.body).toContain('lector1');
    expect(r.logout!.status).toBe(200);
    expect(r.afterLogout!.status).toBe(401);

    // El reinicio quedó en la auditoría a nombre del usuario del panel.
    const audit = await vm.sh("grep -a 'restart' /var/lib/hangar/audit.log | tail -n 3");
    expect(audit.out).toContain('admin1');
  }, 300_000);

  it('deshabilitar el módulo detiene el panel y quita su sudoers, pero conserva los usuarios', async () => {
    const r = await vm.hangar('module', 'disable', 'panel');
    expect(r.code, r.out + r.err).toBe(0);
    expect((await vm.sh('systemctl is-active hangar-panel')).out.trim()).not.toBe('active');
    expect((await vm.sh('test -e /etc/sudoers.d/hangar-panel')).code).not.toBe(0);
    expect((await vm.sh('test -s /var/lib/hangar/panel/panel.db')).code).toBe(0);
    expect((await vm.sh('sudo -u hangar-panel sudo -n /opt/hangar/current/bin/hangar status --json')).code).not.toBe(0);
  }, 300_000);

  it('modo ip: dominio propio, solo desde las IP permitidas (D-098)', async () => {
    const ip = await vm.ip();
    const domain = `panel.${ip}.sslip.io`;
    await vm.sh('cp /etc/hangar/server.yml /root/server.yml.antes-panel-ip');
    // Solo la IP de la VM: desde la VM se entra, desde este PC no.
    await vm.exec(['tee', '-a', '/etc/hangar/server.yml'], { sudo: true, input: `panel:\n  access: ip\n  domain: ${domain}\n  allow_ips: [${ip}]\n` });
    const r = await vm.hangar('module', 'enable', 'panel');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain(`panel listo en https://${domain}`);
    expect((await vm.sh('systemctl show hangar-panel -p Environment')).out).toContain(`HANGAR_PANEL_NETWORKS=${ip}/32`);
    expect((await vm.sh('test -e /etc/cron.d/hangar-panel')).code).not.toBe(0);

    const curl = (url: string) => vm.sh(`curl -sk -o /dev/null -w '%{http_code}' --resolve ${domain}:443:${ip} --resolve ${domain}:80:${ip} ${url}`);
    // Desde una IP permitida: llega a panel-api (401 sin sesión) y a panel-web.
    for (let i = 0; i < 20 && (await curl(`https://${domain}/api/auth/me`)).out !== '401'; i++) await new Promise((res) => setTimeout(res, 1000));
    expect((await curl(`https://${domain}/api/auth/me`)).out).toBe('401');
    expect((await curl(`https://${domain}/`)).out).toBe('200');
    expect((await curl(`http://${domain}/`)).out).toBe('301');
    // Desde este PC (otra IP): Nginx rechaza.
    const fromPc = await execa('curl', ['-sk', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '-w', '%{http_code}', '--resolve', `${domain}:443:${ip}`, `https://${domain}/api/auth/me`], { reject: false });
    expect(fromPc.stdout).toBe('403');
    // panel-api ya no acepta Tailscale, aunque alguien llegue con esa IP.
    const ts = await vm.sh("curl -s -H 'X-Forwarded-For: 100.64.0.1' http://127.0.0.1:3900/api/auth/me");
    expect(ts.out).toContain('el panel no responde desde esta IP');

    // Volver a Tailscale (sin conectar): el vhost público se quita.
    await vm.sh('cp /root/server.yml.antes-panel-ip /etc/hangar/server.yml');
    const back = await vm.hangar('module', 'enable', 'panel');
    expect(back.code, back.out + back.err).toBe(0);
    expect((await vm.sh('test -e /etc/nginx/sites-enabled/hangar-panel.conf')).code).not.toBe(0);
    expect((await vm.sh('systemctl show hangar-panel -p Environment')).out).toContain('HANGAR_PANEL_ACCESS=tailscale');
    expect((await curl(`https://${domain}/api/auth/me`)).out).not.toBe('401');
  }, 600_000);
});
