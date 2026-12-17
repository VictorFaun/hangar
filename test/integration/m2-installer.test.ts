/**
 * M2 – Instalador. Listo cuando: en una VM nueva, --fresh termina con doctor en verde;
 * correrlo una segunda vez no cambia nada; y --adopt sobre una VM con una app antigua la deja intacta.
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
    expect(first.out).toContain('Todo en orden.');
    expect(first.out).toMatch(/HANGAR_KEY standard/);
    expect(first.out).toMatch(/HANGAR_KEY protected/);
  });

  it('deja carpetas, permisos, usuarios y servicios de la especificación', async () => {
    const r = await vm.sh(
      'stat -c "%n %a %U:%G" /opt/hangar /etc/hangar /etc/hangar/secrets /var/lib/hangar /var/lib/hangar/state.json /var/lib/hangar/audit.log /srv/apps /var/backups/hangar; ' +
        'id apps; id deploy; readlink /opt/hangar/current; readlink /usr/local/bin/hangar; ' +
        'git -C /etc/hangar log --oneline | head -1; cat /etc/hangar/.gitignore; ufw status | head -1; ' +
        'systemctl is-active nginx mysql fail2ban pm2-apps',
    );
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('/etc/hangar/secrets 711 root:root');
    expect(r.out).toContain('/var/lib/hangar 2770 root:hangar');
    expect(r.out).toContain('/var/lib/hangar/state.json 660 root:hangar');
    expect(r.out).toMatch(/uid=\d+\(apps\).*hangar/);
    expect(r.out).toMatch(/uid=\d+\(deploy\).*hangar/);
    expect(r.out).toContain('/opt/hangar/current/bin/hangar');
    expect(r.out).toContain('secrets/');
    expect(r.out).toContain('Status: active');
    expect(r.out.match(/^active$/gm)).toHaveLength(4);
  });

  it('MySQL escucha solo en 127.0.0.1 y SSH quedó endurecido', async () => {
    const r = await vm.sh('ss -Hltn | grep -E ":3306\\b"; sshd -T | grep -E "^(permitrootlogin|passwordauthentication|allowusers) "');
    expect(r.out).toMatch(/127\.0\.0\.1:3306/);
    expect(r.out).toContain('permitrootlogin no');
    expect(r.out).toContain('passwordauthentication no');
    // sshd -T muestra cada usuario de AllowUsers en su propia línea.
    expect(r.out).toMatch(/^allowusers ubuntu$/m);
    expect(r.out).toMatch(/^allowusers deploy$/m);
  });

  it('la llave standard solo puede ejecutar ci-gate (sin shell)', async () => {
    const r = await vm.sh('grep -c "command=\\"sudo -u apps /opt/hangar/current/bin/ci-gate --scope=" /home/deploy/.ssh/authorized_keys; sudo -l -U deploy');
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

describe.skipIf(!hasTarget)('M2: install.sh --adopt sobre una app antigua', () => {
  const vm = new Vm('hangar-adopt');

  beforeAll(async () => {
    await vm.fresh();
    // App "antigua": Node en el puerto 4000 con su propio usuario, detrás de un vhost propio de Nginx.
    const setup = await vm.sh(`set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -q >/dev/null
apt-get install -y -q nginx nodejs >/dev/null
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
server { listen 80; server_name legacy.test; location / { proxy_pass http://127.0.0.1:4000; } }
NGX
ln -sf /etc/nginx/sites-available/legacy.conf /etc/nginx/sites-enabled/legacy.conf
systemctl daemon-reload && systemctl enable --now legacy
systemctl reload nginx
sleep 1
curl -sf -H 'Host: legacy.test' http://127.0.0.1/`);
    if (setup.code !== 0) throw new Error(setup.out + setup.err);
  });

  afterAll(async () => {
    await vm.destroy();
  });

  it('no modifica el vhost, el proceso ni el puerto de la app antigua', async () => {
    const before = await vm.sh('sha256sum /etc/nginx/sites-available/legacy.conf; systemctl show -p MainPID --value legacy; ls /etc/nginx/sites-enabled');
    const r = await vm.install('--adopt');
    expect(r.code, r.out + r.err).toBe(0);
    const after = await vm.sh('sha256sum /etc/nginx/sites-available/legacy.conf; systemctl show -p MainPID --value legacy; ls /etc/nginx/sites-enabled');
    // Mismo vhost, mismo PID; solo se agregan los archivos de hangar (default no se toca en --adopt)
    expect(after.out.split('\n').slice(0, 2)).toEqual(before.out.split('\n').slice(0, 2));
    expect(after.out).toContain('legacy.conf');
    expect(after.out).toContain('default');
    const curl = await vm.sh("curl -sf -H 'Host: legacy.test' http://127.0.0.1/");
    expect(curl.out).toBe('legacy ok');
  });
});
