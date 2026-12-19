/**
 * M3 – Provisión de apps y entornos. Listo cuando: en la VM se crean y se borran los ejemplos
 * (app sola, web sola y proyecto) sin dejar restos, y `apply` repetido no cambia nada.
 * Parte del snapshot "instalado" que deja la prueba de M2.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { hasTarget, Vm } from './helpers';

describe.skipIf(!hasTarget)('M3: apply, env, vars y remove en la VM', () => {
  const vm = new Vm(process.env.HANGAR_VM_NAME ?? 'hangar');
  let ip = '';
  const put = async (file: string, content: string) => {
    const r = await vm.exec(['tee', file], { sudo: true, input: content });
    expect(r.code, r.err).toBe(0);
  };

  beforeAll(async () => {
    const restored = await vm.npmVm('restore', 'instalado');
    if (restored.code !== 0) {
      await vm.fresh();
      const inst = await vm.install('--fresh');
      expect(inst.code, inst.out + inst.err).toBe(0);
    }
    ip = await vm.ip();
    const d = (name: string) => `${name}.${ip}.sslip.io`;
    await put(
      '/etc/hangar/apps/api-demo.yml',
      `name: api-demo\ntype: api\nhealthcheck: /health\nenvironments:\n  prod:\n    domain: ${d('api')}\n    database: demo\n  qa:\n    domain: ${d('qa-api')}\n    branch: qa\n    database: demo_qa\n    nginx:\n      basic_auth: true\n`,
    );
    await put('/etc/hangar/apps/web-demo.yml', `name: web-demo\ntype: static\nspa: true\nenvironments:\n  prod:\n    domain: ${d('web')}\n`);
    await put(
      '/etc/hangar/apps/clinica.yml',
      `name: clinica\nbase_domain: clinica.${ip}.sslip.io\nrouting: same-domain\ncomponents:\n  api:\n    type: api\n  web:\n    type: static\n    public_config:\n      apiUrl: \${api.url}\nenvironments:\n  prod:\n    database: clinica\n`,
    );
  }, 900_000);

  it('valida y aplica los tres ejemplos', async () => {
    expect((await vm.hangar('validate')).code).toBe(0);
    for (const app of ['api-demo', 'web-demo', 'clinica']) {
      const r = await vm.hangar('apply', app, '--yes');
      expect(r.code, r.out + r.err).toBe(0);
    }
    const r = await vm.sh(
      'stat -c "%n %a %U:%G" /srv/hangar/apps/api-demo/prod /srv/hangar/apps/api-demo/prod/shared/.env /srv/hangar/apps/api-demo/prod/shared/.env.migrate /srv/hangar/apps/web-demo/prod; ' +
        'nginx -t 2>&1; ls /etc/nginx/sites-enabled; mysql -N -e "SHOW DATABASES" ; mysql -N -e "SELECT User, Host FROM mysql.user WHERE User LIKE \'demo%\'"',
    );
    expect(r.out).toContain('/srv/hangar/apps/api-demo/prod 750 hangar-apps:hangar-apps');
    expect(r.out).toContain('/srv/hangar/apps/api-demo/prod/shared/.env 600 hangar-apps:hangar-apps');
    expect(r.out).toContain('/srv/hangar/apps/api-demo/prod/shared/.env.migrate 600 hangar-apps:hangar-apps');
    expect(r.out).toContain('/srv/hangar/apps/web-demo/prod 750 hangar-apps:www-data');
    expect(r.out).toContain('syntax is ok');
    expect(r.out).toContain('hangar-clinica-web-prod.conf');
    expect(r.out).toMatch(/^demo_qa$/m);
    expect(r.out).toMatch(/demo_app\s+127\.0\.0\.1/);
    // Las credenciales del .env funcionan con MySQL.
    const login = await vm.sh('set -a; . /srv/hangar/apps/api-demo/prod/shared/.env; mysql -h127.0.0.1 -u"$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" -e "SELECT 1"');
    expect(login.code, login.err).toBe(0);
    // El sitio responde por HTTPS (web sin deploy: 404 de Nginx, no error de TLS ni de conexión).
    const curl = await vm.sh(`curl -sk -o /dev/null -w "%{http_code}" https://web.${ip}.sslip.io/`);
    expect(['200', '403', '404']).toContain(curl.out.trim());
  }, 900_000);

  it('un segundo apply no cambia nada', async () => {
    for (const app of ['api-demo', 'web-demo', 'clinica']) {
      const r = await vm.hangar('apply', app, '--yes');
      expect(r.code).toBe(0);
      expect(r.out).toContain('Sin cambios');
    }
    const dry = await vm.hangar('apply', 'api-demo', '--dry-run');
    expect(dry.out).not.toMatch(/· (escribir|crear carpeta|ejecutar|SQL)/);
  }, 600_000);

  it('vars, pause, resume y env add/remove', async () => {
    expect((await vm.hangar('vars', 'set', 'api-demo@qa', 'JWT_SECRET=abc')).code).toBe(0);
    const list = await vm.hangar('vars', 'list', 'api-demo@qa');
    expect(list.out).toContain('JWT_SECRET');
    expect(list.out).not.toContain('abc');
    expect((await vm.hangar('pause', 'web-demo@prod')).code).toBe(0);
    const paused = await vm.sh(`curl -sk -o /dev/null -w "%{http_code}" https://web.${ip}.sslip.io/`);
    expect(paused.out.trim()).toBe('503');
    expect((await vm.hangar('resume', 'web-demo@prod')).code).toBe(0);
    const add = await vm.hangar('env', 'add', 'api-demo', 'demo', '--from', 'qa');
    expect(add.code, add.out + add.err).toBe(0);
    expect(add.out).toContain('JWT_SECRET');
    expect((await vm.hangar('apply', 'api-demo@demo', '--yes')).code).toBe(0);
    const rm = await vm.hangar('env', 'remove', 'api-demo@demo', '--yes');
    expect(rm.code, rm.out + rm.err).toBe(0);
  }, 900_000);

  it('remove borra los ejemplos sin dejar restos', async () => {
    for (const app of ['api-demo', 'web-demo', 'clinica']) {
      const r = await vm.hangar('remove', app, '--confirm', app);
      expect(r.code, r.out + r.err).toBe(0);
    }
    const r = await vm.sh(
      'ls -A /srv/hangar/apps; ls /etc/nginx/sites-enabled | grep -v "^hangar-default.conf$" | grep -c "^hangar-" || true; ls /etc/ssl/hangar 2>/dev/null; ' +
        'mysql -N -e "SHOW DATABASES" | grep -cE "^(demo|demo_qa|clinica)$" || true; ' +
        'mysql -N -e "SELECT COUNT(*) FROM mysql.user WHERE User LIKE \'demo%\' OR User LIKE \'clinica%\'"; ' +
        'sudo -u hangar-apps bash -c "source ~/.nvm/nvm.sh >/dev/null; pm2 jlist" | grep -c demo || true; ' +
        'jq ".units | length" /var/lib/hangar/state.json; ls /etc/hangar/apps',
    );
    // hangar-default.conf es el servidor por defecto del sistema (cierra dominios desconocidos): se queda.
    const lines = r.out.trim().split('\n');
    expect(lines).toEqual(['0', '0', '0', '0', '0']);
    // Los respaldos sí quedan
    const backups = await vm.sh('ls /var/backups/hangar/api-demo/prod/ | grep -c removed');
    expect(backups.out.trim()).toBe('1');
  }, 900_000);
});
