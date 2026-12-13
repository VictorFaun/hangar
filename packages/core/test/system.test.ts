import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildModel, parseRegistryYaml } from '../src/config/load';
import type { ServerConfig } from '../src/config/types';
import { exists } from '../src/fsx';
import { applyNginxChanges, NginxTestError } from '../src/nginx/apply';
import { limitZones } from '../src/nginx/global';
import { writeSystemFiles } from '../src/system';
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
    expect(env.runner.commands()).toEqual([]);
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
