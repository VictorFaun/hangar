import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import type { ServerConfig } from '../src/config/types';
import { setModule } from '../src/modules';
import { normalizeNetwork, panelAccess, TAILSCALE_NETWORKS } from '../src/panel/access';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

const BASE: ServerConfig = { schema_version: 1, server: { name: 'vps', admin_user: 'admin', email: 'ops@example.com', timezone: 'UTC' } };
const withPanel = (panel: ServerConfig['panel']): ServerConfig => ({ ...BASE, ...(panel ? { panel } : {}) });

const SERVER_YML = (panel = '') => `schema_version: 1
server:
  name: vps
  admin_user: admin
  email: ops@example.com
  timezone: UTC
certs:
  mode: self-signed
${panel}modules:
  panel: false
`;

describe('acceso al panel (D-098)', () => {
  it('por defecto es Tailscale', () => {
    expect(panelAccess(BASE)).toEqual({ access: { mode: 'tailscale', networks: TAILSCALE_NETWORKS }, issues: [] });
    expect(panelAccess(withPanel({ access: 'tailscale', domain: 'panel.example.com' })).issues).toEqual(['panel.domain y panel.allow_ips solo se usan con panel.access: ip']);
  });

  it('en modo ip pide dominio e IP, y normaliza las redes', () => {
    expect(panelAccess(withPanel({ access: 'ip', domain: 'panel.example.com', allow_ips: ['203.0.113.9', '198.51.100.0/24', '2001:DB8::/48', '203.0.113.9/32'] }))).toEqual({
      access: { mode: 'ip', domain: 'panel.example.com', networks: ['203.0.113.9/32', '198.51.100.0/24', '2001:db8::/48'] },
      issues: [],
    });
    expect(panelAccess(withPanel({ access: 'ip' })).issues).toEqual([
      'con panel.access: ip falta panel.domain (el dominio del panel, con su certificado)',
      'con panel.access: ip falta panel.allow_ips (las IP desde las que se entra)',
    ]);
  });

  it.each([
    ['0.0.0.0/0', 'demasiado amplio'],
    ['10.0.0.0/8', 'demasiado amplio'],
    ['::/0', 'demasiado amplio'],
    ['999.1.1.1', 'no es una IP válida'],
    ['203.0.113.9/33', 'pasa de /32'],
    ['203.0.113.9/24/1', 'no es un rango válido'],
    ['203.0.113.9/x', 'no es un rango válido'],
  ])('rechaza %s', (entry, message) => {
    expect(normalizeNetwork(entry).error).toContain(message);
    expect(panelAccess(withPanel({ access: 'ip', domain: 'panel.example.com', allow_ips: [entry] })).access).toBeUndefined();
  });

  it('server.yml: el bloque panel se valida y su dominio no puede ser el de una app', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER_YML('panel:\n  access: ip\n  domain: tienda.example.com\n  allow_ips: [203.0.113.9]\n'));
    await env.put('etc/hangar/apps/tienda.yml', 'name: tienda\ntype: static\nenvironments:\n  prod:\n    domain: tienda.example.com\n');
    let issues = (await loadConfig(env.sys.paths)).issues.map((i) => i.message);
    expect(issues).toContain('el dominio tienda.example.com ya lo usa tienda@prod');

    await env.put('etc/hangar/server.yml', SERVER_YML('panel:\n  access: ip\n  allow_ips: [0.0.0.0/0]\n'));
    issues = (await loadConfig(env.sys.paths)).issues.map((i) => i.message);
    expect(issues.join('\n')).toMatch(/falta panel\.domain/);
    expect(issues.join('\n')).toMatch(/demasiado amplio/);

    await env.put('etc/hangar/server.yml', SERVER_YML('panel:\n  access: vpn\n'));
    expect((await loadConfig(env.sys.paths)).issues.length).toBeGreaterThan(0);
  });

  it('con Let\'s Encrypt, el primer certificado del panel usa un vhost HTTP temporal que se quita al terminar', async () => {
    env = await testEnv();
    const yml = SERVER_YML('panel:\n  access: ip\n  domain: panel.example.com\n  allow_ips: [203.0.113.9]\ndns:\n  check: false\n').replace('mode: self-signed', 'mode: letsencrypt-staging');
    await env.put('etc/hangar/server.yml', yml);
    const file = env.sys.paths.vhostFile('_panel-acme');
    let during: string | undefined;
    env.runner.on('certbot', async () => {
      during = await readFile(file, 'utf8').catch(() => undefined);
      return { exitCode: 1, stderr: 'Some challenges have failed.' };
    });
    await expect(setModule(env.sys, 'panel', true)).rejects.toThrow(/certbot no pudo emitir/);
    expect(during).toContain('server_name panel.example.com;');
    expect(during).toContain('acme.conf;');
    expect(await readFile(file, 'utf8').catch(() => undefined)).toBeUndefined();
    expect(await readFile(env.sys.paths.vhostLink('_panel-acme'), 'utf8').catch(() => undefined)).toBeUndefined();
  });

  it('module enable panel en modo ip emite el certificado y le pasa todo al instalador', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER_YML('panel:\n  access: ip\n  domain: panel.example.com\n  allow_ips: [203.0.113.9, 198.51.100.0/24]\n'));
    await setModule(env.sys, 'panel', true);
    const cert = env.runner.calls.find((c) => c.file === 'openssl' && c.args.includes('req'));
    expect(cert?.args).toContain('subjectAltName=DNS:panel.example.com');
    const script = env.runner.calls.find((c) => c.file === 'bash')!;
    expect(script.args[1]).toBe('enable');
    expect(script.opts.env).toMatchObject({
      PANEL_ACCESS: 'ip',
      PANEL_NETWORKS: '203.0.113.9/32,198.51.100.0/24',
      PANEL_DOMAIN: 'panel.example.com',
    });
    expect(String(script.opts.env!.PANEL_CERT).replaceAll('\\', '/')).toMatch(/etc\/ssl\/hangar\/hangar_panel\/fullchain\.pem$/);
  });

  it('module enable panel en modo tailscale no emite certificados', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER_YML());
    await setModule(env.sys, 'panel', true);
    expect(env.runner.calls.some((c) => c.file === 'openssl' || c.file === 'certbot')).toBe(false);
    expect(env.runner.calls.find((c) => c.file === 'bash')!.opts.env).toMatchObject({ PANEL_ACCESS: 'tailscale', PANEL_NETWORKS: TAILSCALE_NETWORKS.join(',') });
  });

  it('con server.yml inválido no se toca nada', async () => {
    env = await testEnv();
    await env.put('etc/hangar/server.yml', SERVER_YML('panel:\n  access: ip\n'));
    await expect(setModule(env.sys, 'panel', true)).rejects.toThrow(/falta panel\.domain/);
    expect(env.runner.calls.some((c) => c.file === 'bash')).toBe(false);
  });
});
