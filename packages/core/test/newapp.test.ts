import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { exists } from '../src/fsx';
import { defaultDatabase, newApp, renderNewApp, saveRegistryEdit, type NewAppSpec } from '../src/newapp';
import { previewNewApp, previewRegistry } from '../src/preview';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

const SERVER = `schema_version: 1
server:
  name: vps1
  admin_user: ubuntu
  email: a@example.com
  timezone: UTC
certs:
  mode: self-signed
`;

const API: NewAppSpec = {
  name: 'api-tienda',
  type: 'api',
  repo: 'mi-org/api-tienda',
  migrations: 'command',
  migrationsCommand: 'npm run migrate',
  environments: [
    { name: 'prod', domain: 'api.tienda.cl', branch: 'main' },
    { name: 'qa', domain: 'qa-api.tienda.cl', branch: 'qa' },
    { name: 'demo', domain: 'demo-api.tienda.cl' },
  ],
};

async function setup(): Promise<TestEnv> {
  const t = await testEnv();
  await t.put('etc/hangar/server.yml', SERVER);
  return t;
}

describe('hangar new', () => {
  it('arma el registro con bases por defecto y deploy manual sin rama', () => {
    expect(defaultDatabase('api-tienda', 'prod')).toBe('api_tienda');
    expect(defaultDatabase('api-tienda', 'qa')).toBe('api_tienda_qa');
    const text = renderNewApp(API);
    expect(text).toContain('name: api-tienda\ntype: api\nrepo: mi-org/api-tienda\nhealthcheck: /health\nmigrations:\n  tool: command\n  command: "npm run migrate"');
    expect(text).toContain('  prod:\n    domain: api.tienda.cl\n    branch: main\n    database: api_tienda\n');
    expect(text).toContain('  demo:\n    domain: demo-api.tienda.cl\n    deploy: manual\n    database: api_tienda_demo\n');
    const web = renderNewApp({ name: 'web-tienda', type: 'static', repo: 'mi-org/web', environments: [{ name: 'prod', domain: 'tienda.cl', branch: 'main' }] });
    expect(web).not.toContain('database');
    expect(web).not.toContain('healthcheck');
  });

  it('valida cada dato antes de escribir nada', () => {
    const bad = (patch: Partial<NewAppSpec>) => () => renderNewApp({ ...API, ...patch });
    expect(bad({ name: 'Api_Tienda' })).toThrow(/nombre de app inválido/);
    expect(bad({ repo: 'mi-org/api;rm -rf' })).toThrow(/repo inválido/);
    expect(bad({ type: 'docker' as NewAppSpec['type'] })).toThrow(/tipo inválido/);
    expect(bad({ environments: [] })).toThrow(/al menos un entorno/);
    expect(bad({ environments: [{ name: 'prod', domain: 'no es dominio' }] })).toThrow(/dominio inválido/);
    expect(bad({ environments: [{ name: 'prod', domain: 'a.cl', branch: '../x' }] })).toThrow(/rama inválida/);
    expect(bad({ environments: [{ name: 'prod', domain: 'a.cl' }, { name: 'prod', domain: 'b.cl' }] })).toThrow(/repetido/);
    expect(bad({ migrationsCommand: 'npm run migrate\nrm -rf /' })).toThrow(/una sola línea/);
    expect(bad({ migrationsCommand: '' })).toThrow(/necesita el comando/);
  });

  it('escribe un registro válido, hace commit y no pisa uno existente', async () => {
    env = await setup();
    const r = await newApp(env.sys, await loadConfig(env.sys.paths), API);
    expect(r.changed).toBe(true);
    const model = await loadConfig(env.sys.paths);
    expect(model.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(model.apps.get('api-tienda')!.units.map((u) => [u.env, u.domain])).toEqual([
      ['prod', 'api.tienda.cl'],
      ['qa', 'qa-api.tienda.cl'],
      ['demo', 'demo-api.tienda.cl'],
    ]);
    await expect(newApp(env.sys, model, API)).rejects.toThrow(/ya existe el registro/);
  });

  it('si la base ya existe fuera de hangar, avisa que hay que elegir otro nombre (D-099)', async () => {
    env = await setup();
    // MySQL ya tiene api_tienda (de otra app) y api_tienda_qa_app como usuario ajeno.
    env.runner.on('mysql', (c) => {
      const sql = String(c.opts.input ?? '');
      if (/SCHEMA_NAME = 'api_tienda'/.test(sql)) return { stdout: 'api_tienda\n' };
      if (/'api_tienda_qa_app'/.test(sql)) return { stdout: 'api_tienda_qa_app@localhost\n' };
      return {};
    });
    const model = await loadConfig(env.sys.paths);
    const err = await newApp(env.sys, model, API).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('hay que elegir otro nombre de base de datos');
    expect((err as Error).message).toContain('prod: la base api_tienda no se puede usar (ya existe en MySQL). Elige otro nombre, por ejemplo api_tienda_2 (--database prod=api_tienda_2)');
    expect((err as Error).message).toContain('qa: la base api_tienda_qa no se puede usar (ya existen en MySQL los usuarios api_tienda_qa_app)');
    expect(await exists(env.sys.paths.appFile('api-tienda'))).toBe(false);
    // Con nombres elegidos a mano, se crea.
    const spec: NewAppSpec = { ...API, environments: API.environments.map((e) => (e.name === 'prod' ? { ...e, database: 'tienda_api' } : e.name === 'qa' ? { ...e, database: 'tienda_api_qa' } : e)) };
    const r = await newApp(env.sys, model, spec);
    expect(r.text).toContain('database: tienda_api\n');
    expect(r.text).toContain('database: tienda_api_qa\n');
  });

  it('rechaza un dominio que ya usa otra app y --dry-run no escribe', async () => {
    env = await setup();
    await newApp(env.sys, await loadConfig(env.sys.paths), API);
    const model = await loadConfig(env.sys.paths);
    const clash = { ...API, name: 'otra', environments: [{ name: 'prod', domain: 'api.tienda.cl', branch: 'main' }] };
    await expect(newApp(env.sys, model, clash)).rejects.toThrow(/no es válido/);
    const dry = { ...env.sys, dryRun: true, changes: [] };
    await newApp(dry, model, { ...API, name: 'web-nueva', type: 'static', environments: [{ name: 'prod', domain: 'nueva.cl', branch: 'main' }] });
    expect(await exists(env.sys.paths.appFile('web-nueva'))).toBe(false);
    expect(dry.changes.length).toBeGreaterThan(0);
  });

  it('crea un proyecto web + API con dominios por componente y la URL de la API en la web', async () => {
    env = await setup();
    const spec: NewAppSpec = {
      name: 'tienda',
      type: 'project',
      repo: 'mi-org/tienda-api',
      webRepo: 'mi-org/tienda-web',
      migrations: 'sql',
      environments: [
        { name: 'prod', domain: 'www.tienda.cl', branch: 'main' },
        { name: 'qa', domain: 'qa.tienda.cl', branch: 'qa' },
        { name: 'demo', domain: 'demo.tienda.cl', apiDomain: 'api-demo.tienda.cl' },
      ],
    };
    const text = renderNewApp(spec);
    expect(text).toContain('components:\n  api:\n    type: api\n    repo: mi-org/tienda-api\n');
    expect(text).toContain('  web:\n    type: static\n    repo: mi-org/tienda-web\n');
    expect(text).toContain('apiUrl: ${api.url}');
    expect(text).toContain('    domains:\n      web: www.tienda.cl\n      api: api.tienda.cl\n');
    expect(text).toContain('      api: qa-api.tienda.cl\n');
    await newApp(env.sys, await loadConfig(env.sys.paths), spec);
    const model = await loadConfig(env.sys.paths);
    expect(model.issues.filter((i) => i.level === 'error')).toEqual([]);
    const app = model.apps.get('tienda')!;
    expect(app.isProject).toBe(true);
    expect(app.units.map((u) => [u.env, u.component, u.domain]).sort()).toEqual([
      ['demo', 'api', 'api-demo.tienda.cl'],
      ['demo', 'web', 'demo.tienda.cl'],
      ['prod', 'api', 'api.tienda.cl'],
      ['prod', 'web', 'www.tienda.cl'],
      ['qa', 'api', 'qa-api.tienda.cl'],
      ['qa', 'web', 'qa.tienda.cl'],
    ]);
  });

  it('proyecto same-domain: un solo dominio por entorno y la API bajo /api', async () => {
    env = await setup();
    const spec: NewAppSpec = { name: 'consultorio', type: 'project', repo: 'mi-org/consultorio', routing: 'same-domain', environments: [{ name: 'prod', domain: 'consultorio.cl', branch: 'main' }] };
    const text = renderNewApp(spec);
    expect(text).toContain('routing: same-domain');
    expect(text).toContain('  web:\n    type: static\n    repo: mi-org/consultorio\n');
    expect(text).not.toContain('cors_origins');
    expect(text).not.toMatch(/^ {6}api: /m);
    await newApp(env.sys, await loadConfig(env.sys.paths), spec);
    const model = await loadConfig(env.sys.paths);
    expect(model.issues.filter((i) => i.level === 'error')).toEqual([]);
    const units = model.apps.get('consultorio')!.units;
    expect(units.find((u) => u.component === 'web')!.domain).toBe('consultorio.cl');
    expect(units.find((u) => u.component === 'web')!.apiMounts?.length).toBe(1);
    expect(() => renderNewApp({ ...spec, environments: [{ name: 'prod', domain: 'consultorio.cl', apiDomain: 'api.consultorio.cl' }] })).toThrow(/solo para proyectos con routing subdomains/);
    expect(() => renderNewApp({ ...API, webRepo: 'a/b' })).toThrow(/solo para proyectos/);
    expect(() => renderNewApp({ ...spec, webRepo: 'mal repo' })).toThrow(/repo de la web inválido/);
  });
});

describe('hangar edit', () => {
  it('guarda un cambio válido conservando el resto, ignora lo que no cambió y rechaza lo inválido', async () => {
    env = await setup();
    await newApp(env.sys, await loadConfig(env.sys.paths), API);
    const file = env.sys.paths.appFile('api-tienda');
    const original = await readFile(file, 'utf8');
    const model = await loadConfig(env.sys.paths);
    expect(await saveRegistryEdit(env.sys, model, 'api-tienda', original)).toEqual({ app: 'api-tienda', changed: false });

    const edited = original.replace('    database: api_tienda_qa\n', '    database: api_tienda_qa\n    instances: 2\n');
    expect(await saveRegistryEdit(env.sys, model, 'api-tienda', edited)).toEqual({ app: 'api-tienda', changed: true });
    expect(await readFile(file, 'utf8')).toBe(edited);

    const after = await loadConfig(env.sys.paths);
    await expect(saveRegistryEdit(env.sys, after, 'api-tienda', edited.replace('type: api', 'type: nada'))).rejects.toThrow(/no es válido/);
    await expect(saveRegistryEdit(env.sys, after, 'api-tienda', edited.replace('name: api-tienda', 'name: otro-nombre'))).rejects.toThrow(/no coincide con el archivo/);
    expect(await readFile(file, 'utf8')).toBe(edited);
    await expect(saveRegistryEdit(env.sys, after, 'no-existe', 'x')).rejects.toThrow(/hangar new no-existe/);
  });
});

describe('vista previa del registro (panel, nivel 3)', () => {
  it('muestra lo que haría apply y el DNS sin escribir nada', async () => {
    env = await setup();
    const model = await loadConfig(env.sys.paths);
    const r = await previewNewApp(env.sys, model, API);
    expect(r.text).toContain('name: api-tienda');
    expect(r.applyError).toBeUndefined();
    expect(r.changes.length).toBeGreaterThan(0);
    expect(r.changes.some((c) => c.target.includes('api-tienda'))).toBe(true);
    expect(r.dns.map((d) => [d.domain, d.ok])).toEqual([
      ['api.tienda.cl', true],
      ['demo-api.tienda.cl', true],
      ['qa-api.tienda.cl', true],
    ]);
    expect(r.ip).toBe('203.0.113.10');
    expect(r.domainsChanged).toBe(true);
    expect(await exists(env.sys.paths.appFile('api-tienda'))).toBe(false);
    expect(env.sys.changes).toEqual([]);
  });

  it('marca los dominios que no apuntan al servidor y si una edición cambia dominios', async () => {
    env = await setup();
    env.sys.net.resolveHost = async (d: string) => (d.startsWith('qa-') ? ['198.51.100.7'] : ['203.0.113.10']);
    await newApp(env.sys, await loadConfig(env.sys.paths), API);
    const model = await loadConfig(env.sys.paths);
    await expect(previewNewApp(env.sys, model, API)).rejects.toThrow(/ya existe/);
    const text = await readFile(env.sys.paths.appFile('api-tienda'), 'utf8');
    const same = await previewRegistry(env.sys, model, 'api-tienda', text.replace('healthcheck: /health', 'healthcheck: /salud'));
    expect(same.domainsChanged).toBe(false);
    expect(same.dns.find((d) => d.domain === 'qa-api.tienda.cl')).toMatchObject({ ok: false, addresses: ['198.51.100.7'] });
    const moved = await previewRegistry(env.sys, model, 'api-tienda', text.replace('qa-api.tienda.cl', 'pruebas-api.tienda.cl'));
    expect(moved.domainsChanged).toBe(true);
    await expect(previewRegistry(env.sys, model, 'api-tienda', text.replace('type: api', 'type: nada'))).rejects.toThrow(/no es válido/);
  });
});
