import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildModel, parseRegistryYaml } from '../src/config/load';
import type { ServerConfig } from '../src/config/types';
import { exists } from '../src/fsx';
import { applyNginxChanges, NginxTestError } from '../src/nginx/apply';
import { limitZones } from '../src/nginx/global';
import { convertHour, defaultSiteDecision, hasDefaultServer80, writeSystemFiles } from '../src/system';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const server: ServerConfig = {
  schema_version: 1,
  server: { name: 'dev', admin_user: 'ubuntu', email: 'a@b.cl', timezone: 'America/Santiago', ssh_port: 2222 },
  backups: { hour: '02:15' },
};

describe('nginx: transacción con nginx -t', () => {
  it('restaura los archivos si nginx -t falla y no recarga', async () => {
    env = await testEnv();
    const f = await env.put('etc/nginx/sites-available/hangar-x.conf', 'viejo');
    env.runner.on('nginx -t', { exitCode: 1, stderr: 'nginx: [emerg] unknown directive "rompe"' });
    await expect(applyNginxChanges(env.sys, [{ kind: 'file', file: f, content: 'rompe;' }])).rejects.toBeInstanceOf(NginxTestError);
    expect(await readFile(f, 'utf8')).toBe('viejo');
    expect(env.runner.commands()).toEqual(['nginx -t -q']);
  });

  it('aplica, prueba y recarga cuando todo está bien', async () => {
    env = await testEnv();
    const f = path.join(env.root, 'etc/nginx/conf.d/hangar.conf');
    await env.put('etc/nginx/conf.d/.keep', '');
    expect(await applyNginxChanges(env.sys, [{ kind: 'file', file: f, content: 'ok;' }])).toBe(true);
    expect(env.runner.commands()).toEqual(['nginx -t -q', 'systemctl reload nginx']);
    // Sin cambios: ni prueba ni recarga
    expect(await applyNginxChanges(env.sys, [{ kind: 'file', file: f, content: 'ok;' }])).toBe(false);
    expect(env.runner.commands()).toHaveLength(2);
  });
});

describe('system: archivos generados', () => {
  it('escribe sudoers, cron, fail2ban, snippets y conf.d con zonas', async () => {
    env = await testEnv();
    for (const d of ['etc/nginx/conf.d', 'etc/fail2ban', 'etc/logrotate.d', 'etc/cron.d', 'etc/sudoers.d', 'etc/letsencrypt']) await env.put(`${d}/.keep`, '');
    await env.put('etc/nginx/nginx.conf', 'http {\n  # server_tokens off;\n}\n');
    const r = parseRegistryYaml(
      'apps/api.yml',
      'name: api\ntype: api\nenvironments:\n  prod:\n    domain: api.cl\n    nginx:\n      rate_limit: 20r/s\n      locations:\n        /subir:\n          rate_limit: 2r/s\n',
      'api',
    );
    const model = buildModel(server, [r.input!]);
    expect(limitZones(model.apps.values())).toEqual([
      { name: 'hangar_api_prod', rate: '20r/s' },
      { name: 'hangar_api_prod_l0', rate: '2r/s' },
    ]);

    expect(await writeSystemFiles(env.sys, server, model.apps.values(), { defaultSite: true })).toBe(true);
    const p = env.sys.paths;
    const sudoers = await readFile(p.sudoersFile, 'utf8');
    expect(sudoers).toContain('Cmnd_Alias HANGAR_CI_GATE = /opt/hangar/current/bin/ci-gate --scope\\=standard, /opt/hangar/current/bin/ci-gate --scope\\=protected');
    expect(sudoers).toContain('env_keep += "SSH_ORIGINAL_COMMAND"');
    const cron = await readFile(p.cronFile, 'utf8');
    expect(cron).toContain('15 2 * * * root hangar backup run --scheduled');
    expect(cron).toContain('0 4 * * * root hangar db reset --scheduled');
    expect(cron).toContain('30 4 * * * root hangar config push');
    expect(cron).toContain('17 * * * * root hangar doctor --alert');
    expect(cron).toContain('0 5 * * * root hangar cleanup');
    expect(await readFile(p.fail2banJail, 'utf8')).toContain('port = 2222');
    const global = await readFile(p.nginxGlobalConf, 'utf8');
    expect(global).toContain('server_tokens off;');
    expect(global).toContain('limit_req_zone $binary_remote_addr zone=hangar_api_prod:10m rate=20r/s;');
    expect(global).toContain('map $http_upgrade $hangar_connection_upgrade');
    expect(await exists(path.join(p.activeSnippetsDir, 'tls.conf'))).toBe(true);
    expect(await exists(path.join(p.activeSnippetsDir, 'security-headers.conf'))).toBe(true);
    expect(await exists(p.vhostFile('default'))).toBe(true);
    expect(await exists(p.maintenancePage)).toBe(true);
    expect(env.runner.commands()).toContain('nginx -t -q');
    expect(env.runner.commands().some((c) => c.startsWith('visudo -c -q -f'))).toBe(true);

    // Segunda vez: sin cambios
    env.runner.calls.length = 0;
    expect(await writeSystemFiles(env.sys, server, model.apps.values(), { defaultSite: true })).toBe(false);
    expect(env.runner.commands().filter((c) => !c.startsWith('timedatectl'))).toEqual([]);
  });

  it('no duplica limit_req_status si otro archivo de conf.d ya lo fija', async () => {
    env = await testEnv();
    await env.put('etc/nginx/conf.d/mio.conf', 'limit_req_status 503;\n');
    await writeSystemFiles(env.sys, server, []);
    const global = await readFile(env.sys.paths.nginxGlobalConf, 'utf8');
    expect(global).not.toContain('limit_req_status');
    expect(global).toContain('server_tokens off;');
  });

  it('pasa las horas del cron a la zona del sistema sin cambiarla', async () => {
    env = await testEnv();
    await env.put('etc/nginx/conf.d/.keep', '');
    env.runner.on('timedatectl', { stdout: 'Etc/UTC\n' });
    await writeSystemFiles(env.sys, server, []);
    const cron = await readFile(env.sys.paths.cronFile, 'utf8');
    // 02:15 en Santiago es 06:15 o 05:15 UTC según el horario de verano.
    expect(cron).toMatch(/^15 [56] \* \* \* root hangar backup run --scheduled/m);
    expect(cron).toContain('zona del sistema (Etc/UTC)');
    expect(env.runner.commands().some((c) => c.startsWith('timedatectl set-timezone'))).toBe(false);
  });
});

describe('system: convivencia con otro Nginx (D-099)', () => {
  const STOCK = 'server {\n  listen 80 default_server;\n  listen [::]:80 default_server;\n  root /var/www/html;\n  server_name _;\n}\n';
  const md5 = (s: string) => createHash('md5').update(s).digest('hex');

  it('convertHour respeta el horario de verano', () => {
    expect(convertHour({ hour: 3, minute: 0 }, 'America/Santiago', 'Etc/UTC', new Date('2026-07-01T12:00:00Z'))).toEqual({ hour: 7, minute: 0 });
    expect(convertHour({ hour: 3, minute: 0 }, 'America/Santiago', 'Etc/UTC', new Date('2026-01-15T12:00:00Z'))).toEqual({ hour: 6, minute: 0 });
    expect(convertHour({ hour: 23, minute: 30 }, 'Etc/UTC', 'America/Santiago', new Date('2026-07-01T12:00:00Z'))).toEqual({ hour: 19, minute: 30 });
    expect(convertHour({ hour: 4, minute: 5 }, 'UTC', 'UTC', new Date())).toEqual({ hour: 4, minute: 5 });
  });

  it('hasDefaultServer80 solo cuenta listen en el 80 con default_server', () => {
    expect(hasDefaultServer80('listen 80 default_server;')).toBe(true);
    expect(hasDefaultServer80('listen [::]:80 default_server ipv6only=on;')).toBe(true);
    expect(hasDefaultServer80('listen 443 ssl default_server;')).toBe(false);
    expect(hasDefaultServer80('# listen 80 default_server;\nlisten 80;')).toBe(false);
  });

  it('reemplaza el default de Ubuntu sin cambios', async () => {
    env = await testEnv();
    await env.put('etc/nginx/conf.d/.keep', '');
    await env.put('etc/nginx/sites-enabled/default', STOCK);
    env.runner.on('dpkg-query', { stdout: ` /etc/nginx/sites-available/default ${md5(STOCK)}\n /etc/nginx/nginx.conf 0000\n` });
    expect(await defaultSiteDecision(env.sys)).toEqual({ install: true, removeStock: true });
    await writeSystemFiles(env.sys, server, [], { defaultSite: true });
    expect(await exists(env.sys.paths.vhostFile('default'))).toBe(true);
    expect(await exists(path.join(env.root, 'etc/nginx/sites-enabled/default'))).toBe(false);
  });

  it('no toca un default_server propio ni un default modificado', async () => {
    env = await testEnv();
    await env.put('etc/nginx/conf.d/.keep', '');
    const mine = await env.put('etc/nginx/sites-enabled/default', `${STOCK}# mío\n`);
    env.runner.on('dpkg-query', { stdout: ` /etc/nginx/sites-available/default ${md5(STOCK)}\n` });
    await writeSystemFiles(env.sys, server, [], { defaultSite: true });
    expect(await exists(env.sys.paths.vhostFile('default'))).toBe(false);
    expect(await readFile(mine, 'utf8')).toContain('# mío');
  });

  it('un default sin default_server no se quita: hangar instala el suyo al lado', async () => {
    env = await testEnv();
    await env.put('etc/nginx/conf.d/.keep', '');
    const mine = await env.put('etc/nginx/sites-enabled/default', 'server { listen 80; server_name tienda.cl; }\n');
    await writeSystemFiles(env.sys, server, [], { defaultSite: true });
    expect(await exists(env.sys.paths.vhostFile('default'))).toBe(true);
    expect(await exists(mine)).toBe(true);
  });

  it('no duplica server_tokens si nginx.conf ya lo fija', async () => {
    env = await testEnv();
    await env.put('etc/nginx/nginx.conf', 'http {\n  server_tokens off;\n}\n');
    await env.put('etc/nginx/conf.d/.keep', '');
    await writeSystemFiles(env.sys, server, [], { skipNginx: false });
    expect(await readFile(env.sys.paths.nginxGlobalConf, 'utf8')).not.toContain('server_tokens');
  });

  it('no instala un sudoers que visudo rechaza', async () => {
    env = await testEnv();
    await env.put('etc/nginx/conf.d/.keep', '');
    env.runner.on('visudo', { exitCode: 1, stderr: 'syntax error' });
    await expect(writeSystemFiles(env.sys, server, [])).rejects.toThrow(/sudoers inválido/);
    expect(await exists(env.sys.paths.sudoersFile)).toBe(false);
  });
});
