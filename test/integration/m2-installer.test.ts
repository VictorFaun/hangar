/**
 * M2 – Instalador. Listo cuando: en una VM nueva, --fresh termina con doctor en verde;
 * correrlo una segunda vez no cambia nada; y sobre una VM con otras apps (Nginx, MySQL) no las toca (D-099).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasTarget, Vm } from './helpers';

describe.skipIf(!hasTarget)('M2: install.sh --fresh', () => {
  const vm = new Vm(process.env.HANGAR_VM_NAME ?? 'hangar');
  let first: { code: number; out: string; err: string };

  beforeAll(async () => {
    await vm.fresh();
    first = await vm.install('--fresh');
  });

  it('termina con hangar doctor en verde', () => {
    expect(first.code, first.out + first.err).toBe(0);
    // hangar no activa las medidas de seguridad solo (D-113): doctor las recomienda.
    expect(first.out).toContain('seguridad: se recomienda activar');
    expect(first.out).not.toMatch(/^✗ /m);
    expect(first.out).toMatch(/HANGAR_KEY standard/);
    expect(first.out).toMatch(/HANGAR_KEY protected/);
  });

  it('deja carpetas, permisos, usuarios y servicios de la especificación', async () => {
    const r = await vm.sh(
      'stat -c "%n %a %U:%G" /opt/hangar /etc/hangar /etc/hangar/secrets /var/lib/hangar /var/lib/hangar/state.json /var/lib/hangar/audit.log /srv/hangar/apps /var/backups/hangar; ' +
        'id hangar-apps; id hangar-deploy; readlink /opt/hangar/current; readlink /usr/local/bin/hangar; ' +
        'git -C /etc/hangar log --oneline | head -1; cat /etc/hangar/.gitignore; ufw status | head -1; ' +
        'systemctl is-active nginx mysql pm2-hangar-apps; dpkg-query -W -f \'${Status}\\n\' fail2ban 2>/dev/null || echo fail2ban-no-instalado',
    );
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('/etc/hangar/secrets 711 root:root');
    expect(r.out).toContain('/var/lib/hangar 2770 root:hangar');
    expect(r.out).toContain('/var/lib/hangar/state.json 660 root:hangar');
    expect(r.out).toMatch(/uid=\d+\(hangar-apps\).*hangar/);
    expect(r.out).toMatch(/uid=\d+\(hangar-deploy\).*hangar/);
    expect(r.out).toContain('/opt/hangar/current/bin/hangar');
    expect(r.out).toContain('secrets/');
    expect(r.out).toContain('Status: inactive');
    expect(r.out.match(/^active$/gm)).toHaveLength(3);
    expect(r.out).not.toContain('install ok installed');
  });

  it('MySQL escucha solo en 127.0.0.1 y SSH no se tocó (D-113)', async () => {
    const r = await vm.sh('ss -Hltn | grep -E ":3306\\b"; sshd -T | grep -E "^allowusers "; test -e /etc/ssh/sshd_config.d/01-hangar.conf && echo con-dropin || echo sin-dropin');
    expect(r.out).toMatch(/127\.0\.0\.1:3306/);
    expect(r.out).toContain('sin-dropin');
    // Sin AllowUsers: hangar no limita qué cuentas entran.
    expect(r.out).not.toMatch(/^allowusers /m);
  });

  it('la llave standard solo puede ejecutar ci-gate (sin shell)', async () => {
    const r = await vm.sh('grep -c "command=\\"sudo -u hangar-apps /opt/hangar/current/bin/ci-gate --scope=" /home/hangar-deploy/.ssh/authorized_keys; sudo -l -U hangar-deploy');
    expect(r.out).toMatch(/^2$/m);
    // sudo -l escapa el = de los argumentos: --scope\=standard.
    expect(r.out).toMatch(/\/opt\/hangar\/current\/bin\/ci-gate --scope\\?=standard/);
  });

  it('una segunda ejecución no cambia nada', async () => {
    const again = await vm.install('--fresh');
    expect(again.code, again.out + again.err).toBe(0);
    expect(again.out).toContain('Sin cambios: el servidor ya estaba al día.');
    expect(again.out).not.toMatch(/HANGAR_KEY/);
  });

  it('--dry-run no cambia nada', async () => {
    const before = await vm.sh('find /etc/hangar /etc/nginx /etc/cron.d /etc/sudoers.d -type f -newer /var/lib/hangar/state.json | wc -l');
    const dry = await vm.install('--fresh', '--dry-run');
    expect(dry.code, dry.out + dry.err).toBe(0);
    const after = await vm.sh('find /etc/hangar /etc/nginx /etc/cron.d /etc/sudoers.d -type f -newer /var/lib/hangar/state.json | wc -l');
    expect(after.out).toBe(before.out);
  });

  it('hangar security: se activan una por una y doctor queda en verde (D-112, D-113)', async () => {
    const list = await vm.hangar('security', 'list', '--json');
    expect(list.code, list.out + list.err).toBe(0);
    const st = JSON.parse(list.out) as { measures: { id: string; active: boolean; recommended: boolean }[] };
    expect(st.measures.find((m) => m.id === 'firewall')).toMatchObject({ active: false, recommended: true });
    for (const id of ['ssh_max_tries', 'ssh_root_key_only', 'ssh_keys_only', 'firewall', 'fail2ban', 'auto_updates']) {
      const r = await vm.hangar('security', 'set', id, 'on', '--yes');
      expect(r.code, `${id}: ${r.out}${r.err}`).toBe(0);
    }
    const ssh = await vm.sh('sshd -T | grep -E "^(permitrootlogin|passwordauthentication|maxauthtries) "; ufw status | head -1; systemctl is-active fail2ban; fail2ban-client status sshd | head -1');
    expect(ssh.out).toMatch(/^permitrootlogin (without-password|prohibit-password)$/m);
    expect(ssh.out).toContain('passwordauthentication no');
    expect(ssh.out).toContain('maxauthtries 3');
    expect(ssh.out).toContain('Status: active');
    expect(ssh.out).toMatch(/^active$/m);
    // Con avisos y sin terminal, pide --yes y no cambia nada.
    const fw = await vm.hangar('security', 'set', 'firewall', 'off');
    expect(fw.code, fw.out + fw.err).toBe(4);
    expect((await vm.sh('ufw status | head -1')).out).toContain('Status: active');
    const off = await vm.hangar('security', 'set', 'ssh_max_tries', 'off', '--yes');
    expect(off.code, off.out + off.err).toBe(0);
    expect((await vm.sh('sshd -T | grep ^maxauthtries; grep -A7 "^security:" /etc/hangar/server.yml')).out).toMatch(/maxauthtries 6[\s\S]*ssh_max_tries: false/);
    const doctor = await vm.hangar('doctor');
    expect(doctor.out).toContain('Todo en orden.');
    expect(doctor.out).toContain('Apagadas a propósito: máximo 3 intentos');
    const back = await vm.hangar('security', 'set', 'ssh_max_tries', 'on');
    expect(back.code, back.out + back.err).toBe(0);
  });

  it('ShellCheck pasa dentro de la VM', async () => {
    await vm.sh('command -v shellcheck >/dev/null || { apt-get update -q >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q shellcheck >/dev/null; }');
    const r = await vm.exec(['bash', '-c', 'shopt -s nullglob; shellcheck -x -S style installer/install.sh installer/lib/*.sh installer/bin/* installer/modules/*.sh scripts/*.sh 2>&1']);
    expect(r.code, r.out).toBe(0);
  });

  it('guarda un snapshot "instalado" para los hitos siguientes', async () => {
    const r = await vm.npmVm('snapshot', 'instalado');
    expect(r.code, r.out + r.err).toBe(0);
  });
});

describe.skipIf(!hasTarget)('M2: install.sh sobre un servidor con otras apps (D-099)', () => {
  const vm = new Vm('hangar-adopt');

  beforeAll(async () => {
    await vm.fresh();
    // Servidor con cosas propias: una app Node con su usuario detrás de un vhost que es el
    // default_server, y un MySQL con una base api_tienda (con datos) y su usuario.
    const setup = await vm.sh(`set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -q >/dev/null
apt-get install -y -q nginx nodejs mysql-server >/dev/null
id legacy >/dev/null 2>&1 || adduser --disabled-password --gecos '' legacy >/dev/null
cat > /home/legacy/server.js <<'JS'
require('http').createServer((q, s) => s.end('legacy ok')).listen(4000, '127.0.0.1');
JS
cat > /etc/systemd/system/legacy.service <<'UNIT'
[Service]
User=legacy
ExecStart=/usr/bin/node /home/legacy/server.js
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/nginx/sites-available/legacy.conf <<'NGX'
server { listen 80 default_server; server_name legacy.test; location / { proxy_pass http://127.0.0.1:4000; } }
NGX
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/legacy.conf /etc/nginx/sites-enabled/legacy.conf
mysql -uroot <<'SQL'
CREATE DATABASE IF NOT EXISTS api_tienda;
CREATE TABLE IF NOT EXISTS api_tienda.pedidos (id INT PRIMARY KEY);
INSERT IGNORE INTO api_tienda.pedidos VALUES (1), (2);
CREATE USER IF NOT EXISTS 'legacy_db'@'localhost' IDENTIFIED BY 'clave-de-prueba-legacy';
GRANT ALL ON api_tienda.* TO 'legacy_db'@'localhost';
SQL
# Como en muchos VPS: root entra por SSH con contraseña y sin llaves, y hay un servicio UDP.
echo 'root:clave-de-prueba-root' | chpasswd
rm -f /root/.ssh/authorized_keys
printf 'PermitRootLogin yes\nPasswordAuthentication yes\n' > /etc/ssh/sshd_config.d/10-proveedor.conf
systemctl reload ssh
cat > /home/legacy/udp.js <<'JS'
require('dgram').createSocket('udp4').bind(51820, '0.0.0.0');
JS
cat > /etc/systemd/system/legacy-udp.service <<'UNIT'
[Service]
User=legacy
ExecStart=/usr/bin/node /home/legacy/udp.js
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload && systemctl enable --now legacy legacy-udp
systemctl reload nginx
sleep 1
curl -sf -H 'Host: legacy.test' http://127.0.0.1/`);
    if (setup.code !== 0) throw new Error(setup.out + setup.err);
  });

  afterAll(async () => {
    await vm.destroy();
  });

  const snapshot = 'sha256sum /etc/nginx/sites-available/legacy.conf; systemctl show -p MainPID --value legacy; timedatectl show -p Timezone --value; ls /etc/nginx/sites-enabled';

  it('--dry-run no toca la seguridad y la recomienda (D-113)', async () => {
    const r = await vm.install('--dry-run');
    expect(r.code, r.out + r.err).toBe(0);
    const all = r.out + r.err;
    expect(all).toContain('Medidas de seguridad recomendadas sin activar');
    expect(all).not.toContain('ufw --force enable');
    expect(all).toContain('Fin del dry-run: no se cambió nada.');
    expect(all).not.toContain('desde la de hangar (UTC)');
  });

  it('sin opciones: no modifica el vhost, el proceso, la zona horaria ni MySQL', async () => {
    const before = await vm.sh(snapshot);
    const r = await vm.install();
    expect(r.code, r.out + r.err).toBe(0);
    const after = await vm.sh(snapshot);
    expect(after.out.split('\n').slice(0, 3)).toEqual(before.out.split('\n').slice(0, 3));
    expect(after.out).toContain('legacy.conf');
    // Ya hay un default_server propio: hangar no instala el suyo.
    expect(after.out).not.toContain('hangar-default.conf');
    expect((await vm.sh("curl -sf -H 'Host: legacy.test' http://127.0.0.1/")).out).toBe('legacy ok');
    const ssh = await vm.sh('sshd -T | grep -E "^(permitrootlogin|passwordauthentication) "; ufw status | head -1');
    expect(ssh.out).toContain('permitrootlogin yes');
    expect(ssh.out).toContain('passwordauthentication yes');
    expect(ssh.out).toContain('Status: inactive');
    const db = await vm.sh(
      "mysql -uroot -N -e \"SELECT COUNT(*) FROM api_tienda.pedidos; SELECT User FROM mysql.user WHERE User = 'legacy_db'\"; ls /etc/mysql/mysql.conf.d/",
    );
    expect(db.out).toMatch(/^2$/m);
    expect(db.out).toMatch(/^legacy_db$/m);
    expect(db.out).not.toContain('99-hangar.cnf');
    expect(r.out + r.err).toContain('MySQL ya estaba instalado');
  });

  it('activar el firewall deja abiertos los puertos en uso; root con contraseña recibe un aviso (D-105)', async () => {
    const check = await vm.hangar('security', 'set', 'firewall', 'on', '--check', '--json');
    expect(check.code, check.out + check.err).toBe(0);
    expect((JSON.parse(check.out) as { actions: string[] }).actions.join(' ')).toContain('51820/udp');
    const on = await vm.hangar('security', 'set', 'firewall', 'on', '--yes');
    expect(on.code, on.out + on.err).toBe(0);
    expect((await vm.sh('ufw status | grep -c "51820/udp"')).out.trim()).not.toBe('0');
    expect((await vm.sh("curl -sf -H 'Host: legacy.test' http://127.0.0.1/")).out).toBe('legacy ok');
    const root = await vm.hangar('security', 'set', 'ssh_root_key_only', 'on', '--check', '--json');
    expect((JSON.parse(root.out) as { warnings: string[] }).warnings.join(' ')).toContain('root entra hoy por SSH con contraseña');
  });

  it('hangar new pide otro nombre si la base ya existe, y apply no toca la existente', async () => {
    const args = ['new', 'api-tienda', '--type', 'api', '--repo', 'mi-org/api-tienda', '--env', 'prod=api.legacy.test'];
    const taken = await vm.hangar(...args, '--yes');
    expect(taken.code).not.toBe(0);
    expect(taken.out + taken.err).toContain('--database prod=api_tienda_2');
    expect((await vm.sh('test -e /etc/hangar/apps/api-tienda.yml && echo existe || echo no')).out.trim()).toBe('no');
    const n = await vm.hangar(...args, '--database', 'prod=api_tienda_2', '--yes');
    expect(n.code, n.out + n.err).toBe(0);
    expect((await vm.sh('cat /etc/hangar/apps/api-tienda.yml')).out).toContain('database: api_tienda_2');
    const a = await vm.hangar('apply', 'api-tienda@prod', '--no-nginx', '--yes');
    expect(a.code, a.out + a.err).toBe(0);
    const db = await vm.sh("mysql -uroot -N -e \"SHOW DATABASES LIKE 'api_tienda%'; SELECT COUNT(*) FROM api_tienda.pedidos\"");
    expect(db.out).toMatch(/^api_tienda_2$/m);
    expect(db.out).toMatch(/^2$/m);
  });

  it('apply no reemplaza un sitio ajeno con el mismo dominio sin --takeover', async () => {
    const n = await vm.hangar('new', 'web-legacy', '--type', 'static', '--repo', 'mi-org/web-legacy', '--env', 'prod=legacy.test', '--yes');
    expect(n.code, n.out + n.err).toBe(0);
    const a = await vm.hangar('apply', 'web-legacy@prod', '--yes');
    expect(a.code).not.toBe(0);
    expect(a.out + a.err).toContain('--takeover');
    expect((await vm.sh('ls /etc/nginx/sites-enabled')).out).toContain('legacy.conf');
    expect((await vm.sh("curl -sf -H 'Host: legacy.test' http://127.0.0.1/")).out).toBe('legacy ok');
  });

  it('una segunda instalación sobre hangar ya instalado solo revisa', async () => {
    const r = await vm.install();
    expect(r.out, r.err).toContain('hangar ya está instalado');
    expect(r.out).toContain('Sin cambios');
    // El doctor final marca las apps de prueba que quedaron a medias (sin certificado); el resto, en verde.
    expect(r.out).not.toMatch(/^✗ (?!api-tienda@prod|web-legacy@prod)/m);
  });
});
