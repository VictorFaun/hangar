import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildModel, findUnit, findUnits, hasErrors, loadConfig, parseRegistryYaml, parseServerYaml } from '../src/config/load';
import { generatedDomain, mergeLayers } from '../src/config/resolve';
import { formatIssue } from '../src/config/source';
import type { ServerConfig } from '../src/config/types';
import { createPaths, parseRef } from '../src/naming';

const here = path.dirname(fileURLToPath(import.meta.url));
const planPaths = createPaths(path.join(here, 'fixtures', 'plan'));

const SERVER: ServerConfig = { schema_version: 1, server: { name: 's', admin_user: 'admin', email: 'a@b.cl', timezone: 'UTC' } };

/** Valida un registro escrito en el test y devuelve los mensajes. */
function check(yaml: string, name = 'demo', extra: string[] = []) {
  const inputs = [];
  const issues = [];
  for (const [i, text] of [yaml, ...extra].entries()) {
    const n = i === 0 ? name : `otra${i}`;
    const r = parseRegistryYaml(`apps/${n}.yml`, text, n);
    issues.push(...r.issues);
    if (r.input) inputs.push(r.input);
  }
  const model = buildModel(SERVER, inputs);
  issues.push(...model.issues);
  return { model, issues, messages: issues.map(formatIssue) };
}

describe('config: ejemplos del plan', async () => {
  const model = await loadConfig(planPaths);

  it('no tiene errores', () => {
    expect(model.issues.filter((i) => i.level === 'error').map(formatIssue)).toEqual([]);
    expect([...model.apps.keys()].sort()).toEqual(['api-tienda', 'clinica', 'consultorio', 'web-tienda']);
  });

  it('API con cuatro entornos: herencia de defaults, server.yml y entorno', () => {
    const prod = findUnit(model, parseRef('api-tienda@prod'));
    expect(prod).toMatchObject({
      ref: 'api-tienda@prod',
      unit: 'api-tienda',
      vhost: 'api-tienda-prod',
      type: 'api',
      domain: 'api.tienda.cl',
      url: 'https://api.tienda.cl',
      branch: 'main',
      deploy: 'auto',
      protected: true,
      instances: 2,
      memory_limit: '300M',
      database: 'tienda',
      port: 'auto',
      keep_releases: 5,
      node: '24',
      vars: { LOG_LEVEL: 'info' },
      backups: { daily: true, keep_daily: 7, keep_weekly: 4 },
      migrations: { tool: 'command', command: 'npm run migrate', auto: true, timeout: '300s' },
      data: { sanitize: 'npm run db:sanitize', seed: 'npm run db:seed' },
    });
    expect(prod.nginx).toMatchObject({
      max_body_size: '20m',
      proxy_timeout: '60s',
      rate_limit: '20r/s',
      cors_origins: ['https://tienda.cl'],
      basic_auth: false,
      noindex: false,
      cache_static: false,
    });

    const qa = findUnit(model, parseRef('api-tienda@qa'));
    expect(qa).toMatchObject({ protected: false, instances: 1, backups: { daily: false } });
    expect(qa.nginx).toMatchObject({ basic_auth: true, noindex: true, max_body_size: '20m' });
    expect(qa.nginx.rate_limit).toBeUndefined();

    const demo = findUnit(model, parseRef('api-tienda@demo'));
    expect(demo).toMatchObject({ deploy: 'manual', reset: 'daily', database: 'tienda_demo' });
    expect(demo.branch).toBeUndefined();

    const dev = findUnit(model, parseRef('api-tienda@dev'));
    expect(dev.vars).toEqual({ LOG_LEVEL: 'debug' });
  });

  it('web sola con alias y public_config', () => {
    const prod = findUnit(model, parseRef('web-tienda@prod'));
    expect(prod).toMatchObject({
      type: 'static',
      domain: 'tienda.cl',
      aliases: ['www.tienda.cl'],
      redirect_aliases: true,
      spa: true,
      public_config_path: 'assets/config.json',
      public_config: { apiUrl: 'https://api.tienda.cl' },
    });
    expect(prod.nginx.cache_static).toBe(true);
    const demo = findUnit(model, parseRef('web-tienda@demo'));
    expect(demo.public_config).toEqual({ apiUrl: 'https://demo-api.tienda.cl', modoDemo: true });
  });

  it('proyecto clinica: dominios por base_domain, ${api.url} y cors_origins: auto', () => {
    const expected: Record<string, [string, string]> = {
      prod: ['clinica.cl', 'api.clinica.cl'],
      qa: ['qa.clinica.cl', 'qa-api.clinica.cl'],
      dev: ['dev.clinica.cl', 'dev-api.clinica.cl'],
    };
    for (const [env, [web, api]] of Object.entries(expected)) {
      const w = findUnit(model, parseRef(`clinica/web@${env}`));
      const a = findUnit(model, parseRef(`clinica/api@${env}`));
      expect(w.domain).toBe(web);
      expect(a.domain).toBe(api);
      expect(w.public_config).toEqual({ apiUrl: `https://${api}` });
      expect(a.database).toBe(env === 'prod' ? 'clinica' : `clinica_${env}`);
      expect(w.database).toBeUndefined();
      expect(a.vhost).toBe(`clinica-api-${env}`);
      expect(a.unit).toBe('clinica-api');
    }
    const apiProd = findUnit(model, parseRef('clinica/api@prod'));
    expect(apiProd.instances).toBe(2);
    expect(apiProd.nginx.cors_origins).toEqual(['https://clinica.cl', 'https://www.clinica.cl']);
    expect(findUnit(model, parseRef('clinica/web@prod')).aliases).toEqual(['www.clinica.cl']);
    expect(findUnit(model, parseRef('clinica/api@qa')).nginx.cors_origins).toEqual(['https://qa.clinica.cl']);
    expect(findUnit(model, parseRef('clinica/web@prod')).instances).toBe(1);
  });

  it('proyecto sin componente: primero APIs y después webs', () => {
    const units = findUnits(model, parseRef('clinica@prod'));
    expect(units.map((u) => u.ref)).toEqual(['clinica/api@prod', 'clinica/web@prod']);
    expect(() => findUnit(model, parseRef('clinica@prod'))).toThrow(/indica el componente/);
    expect(() => findUnits(model, parseRef('clinica@staging'))).toThrow(/no tiene el entorno/);
    expect(() => findUnits(model, parseRef('nada@prod'))).toThrow(/no existe/);
  });

  it('same-domain: la API se sirve bajo /api de la web', () => {
    const web = findUnit(model, parseRef('consultorio/web@prod'));
    const api = findUnit(model, parseRef('consultorio/api@prod'));
    expect(web.domain).toBe('consultorio.cl');
    expect(api.domain).toBeUndefined();
    expect(api.url).toBe('https://consultorio.cl/api');
    expect(api.mountedAt).toEqual({ path: '/api', webVhost: 'consultorio-web-prod', webComponent: 'web' });
    expect(web.apiMounts).toEqual([{ path: '/api', component: 'api', vhost: 'consultorio-api-prod', ref: 'consultorio/api@prod' }]);
    expect(web.public_config).toEqual({ apiUrl: 'https://consultorio.cl/api', entorno: 'prod' });
    // Con domains.api la API tiene además dominio propio, y ${api.url} sigue siendo la ruta bajo la web.
    const apiQa = findUnit(model, parseRef('consultorio/api@qa'));
    expect(apiQa.domain).toBe('qa-api.consultorio.cl');
    expect(apiQa.url).toBe('https://qa.consultorio.cl/api');
  });

  it('resultado completo estable', () => {
    const all = [...model.apps.values()].flatMap((a) => a.units.map(({ file: _f, ...u }) => u));
    expect(all).toMatchSnapshot();
  });
});

describe('config: errores típicos con archivo, línea y campo', () => {
  it('campo desconocido', () => {
    const { messages } = check(`name: demo
type: api
environments:
  prod:
    domain: demo.cl
    nginx:
      max_body_sise: 20m
`);
    expect(messages).toContain('apps/demo.yml:7:7: environments.prod.nginx.max_body_sise: campo desconocido');
  });

  it('campo desconocido en un entorno de proyecto', () => {
    const { messages } = check(`name: demo
base_domain: demo.cl
components:
  web: { type: static }
environments:
  prod:
    brnach: main
`);
    expect(messages).toContain('apps/demo.yml:7:5: environments.prod.brnach: campo desconocido (no es un campo de entorno ni un componente del proyecto)');
  });

  it('dominio repetido entre apps', () => {
    const { messages } = check(
      `name: demo
type: static
environments:
  prod:
    domain: tienda.cl
`,
      'demo',
      [
        `name: otra1
type: static
environments:
  qa:
    domain: qa.tienda.cl
    aliases: [tienda.cl]
`,
      ],
    );
    expect(messages.some((m) => m.startsWith('apps/otra1.yml:5:5: environments.qa: dominio repetido: tienda.cl ya lo usa demo@prod'))).toBe(true);
  });

  it('referencia a un componente inexistente', () => {
    const { messages } = check(`name: demo
base_domain: demo.cl
components:
  web:
    type: static
    public_config:
      apiUrl: \${api.url}
environments:
  prod: {}
`);
    expect(messages.some((m) => m.includes('referencia a un componente inexistente: ${api.url}'))).toBe(true);
  });

  it('tipos, enums, formatos y obligatorios', () => {
    const { messages } = check(`name: demo
type: worker
repo: sin-barra
environments:
  prod:
    domain: Demo.CL
    port: 80
    instances: dos
    nginx:
      cors_origins: tienda.cl
`);
    expect(messages).toEqual(
      expect.arrayContaining([
        'apps/demo.yml:2:7: type: valor inválido "worker"; opciones: api, static',
        'apps/demo.yml:3:7: repo: repo inválido (usa usuario/repo): "sin-barra"',
        'apps/demo.yml:6:13: environments.prod.domain: dominio inválido (minúsculas, por ejemplo api.tienda.cl): "Demo.CL"',
        'apps/demo.yml:7:11: environments.prod.port: debe ser auto o un número entre 1024 y 65535: 80',
        'apps/demo.yml:8:16: environments.prod.instances: debe ser un número entero',
        'apps/demo.yml:10:21: environments.prod.nginx.cors_origins: debe ser auto o una lista de orígenes (https://dominio): "tienda.cl"',
      ]),
    );
    const missing = check(`name: demo
environments:
  prod: {}
`);
    expect(missing.messages).toContain('apps/demo.yml:1:1: type: falta el campo obligatorio "type"');
  });

  it('nombre de archivo, entornos y dominio obligatorio', () => {
    expect(check(`name: otro\ntype: api\nenvironments:\n  prod:\n    domain: a.cl\n`).messages).toContain(
      'apps/demo.yml:1:7: name: el nombre "otro" no coincide con el archivo (demo.yml)',
    );
    expect(check(`name: demo\ntype: api\nenvironments:\n  Prod:\n    domain: a.cl\n`).messages).toContain(
      'apps/demo.yml:4:3: environments.Prod: nombre inválido: "Prod"',
    );
    expect(check(`name: demo\ntype: api\nenvironments:\n  prod:\n    branch: main\n`).messages).toContain(
      'apps/demo.yml:5:5: environments.prod: falta el campo obligatorio "domain"',
    );
  });

  it('same-domain con dos APIs sin path, puertos y bases repetidas', () => {
    const sd = check(`name: demo
base_domain: demo.cl
routing: same-domain
components:
  web: { type: static }
  api: { type: api }
  admin: { type: api }
environments:
  prod: {}
`);
    expect(sd.messages.filter((m) => m.includes('necesita su propio "path"'))).toHaveLength(2);

    const dup = check(`name: demo
type: api
environments:
  prod:
    domain: a.demo.cl
    port: 3005
    database: demo
  qa:
    domain: b.demo.cl
    port: 3005
    database: demo
`);
    expect(dup.messages).toEqual(
      expect.arrayContaining([
        'apps/demo.yml:10:11: environments.qa.port: puerto repetido: 3005 ya lo usa demo@prod',
        'apps/demo.yml:11:15: environments.qa.database: base repetida: demo ya la usa demo@prod',
      ]),
    );
  });

  it('componentes con nombres reservados (campos de entorno y rutas del panel)', () => {
    const { messages } = check(`name: demo
base_domain: demo.cl
components:
  web: { type: static }
  logs: { type: api }
  vars: { type: api }
environments:
  prod: {}
`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/components\.logs: "logs" es un nombre reservado/),
        expect.stringMatching(/components\.vars: "vars" es un nombre reservado/),
      ]),
    );
    expect(messages.filter((m) => m.includes('reservado'))).toHaveLength(2);
  });

  it('shared_dirs: solo en APIs, sin nombres de hangar ni carpetas repetidas (D-117)', () => {
    const { messages } = check(`name: demo
base_domain: demo.cl
components:
  web: { type: static, shared_dirs: [uploads] }
  api: { type: api, shared_dirs: [uploads, uploads/fotos, logs] }
environments:
  prod: {}
`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/components\.web\.shared_dirs: shared_dirs solo se usa en APIs/),
        expect.stringMatching(/components\.api\.shared_dirs\[1\]: "uploads\/fotos" está dentro de "uploads"/),
        expect.stringMatching(/components\.api\.shared_dirs\[2\]: "logs" ya lo maneja hangar/),
      ]),
    );
    expect(check(`name: demo\ntype: api\nshared_dirs: [../fuera]\nenvironments:\n  prod: { domain: a.cl }\n`).messages).toEqual([expect.stringMatching(/shared_dirs\[0\]: formato inválido/)]);
  });

  it('migraciones sin base y command sin comando', () => {
    const { messages } = check(`name: demo
type: api
migrations:
  tool: command
environments:
  prod:
    domain: a.cl
`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('migrations.tool: command necesita "command"'),
        expect.stringContaining('hay migraciones configuradas pero el entorno no tiene "database"'),
      ]),
    );
  });

  it('YAML con error de sintaxis y claves repetidas', () => {
    const { messages } = check('name: demo\ntype: [api\n');
    expect(messages[0]).toMatch(/^apps\/demo\.yml:\d+:\d+: YAML inválido/);
    const dupKeys = check('name: demo\nname: demo\n');
    expect(dupKeys.messages[0]).toMatch(/YAML inválido/);
  });

  it('las apps que validan no tienen errores', () => {
    const ok = check(`name: demo
type: api
repo: u/demo
environments:
  prod:
    domain: demo.cl
    branch: main
`);
    expect(hasErrors(ok.issues)).toBe(false);
  });
});

describe('config: server.yml', () => {
  it('valida server.yml', () => {
    const ok = parseServerYaml('server.yml', 'schema_version: 1\nserver: { name: dev, admin_user: ubuntu, email: a@b.cl, timezone: America/Santiago }\ncerts: { mode: self-signed }\n');
    expect(ok.issues).toEqual([]);
    const bad = parseServerYaml('server.yml', 'schema_version: 1\nserver: { name: Dev, admin_user: ubuntu, email: a@b.cl, timezone: UTC }\ncerts: { mode: wildcard }\n');
    expect(bad.issues.map(formatIssue)).toEqual(
      expect.arrayContaining([expect.stringContaining('server.name: nombre inválido'), expect.stringContaining('certs.mode: valor inválido "wildcard"')]),
    );
  });

  it('rechaza un schema_version más nuevo', () => {
    const r = parseServerYaml('server.yml', 'schema_version: 99\nserver: { name: dev, admin_user: ubuntu, email: a@b.cl, timezone: UTC }\n');
    expect(r.issues[0]!.message).toMatch(/más nuevo/);
  });

  it('el server.yml de la VM de desarrollo es válido', async () => {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(path.join(here, '..', '..', '..', 'dev', 'server.dev.yml'), 'utf8');
    expect(parseServerYaml('server.dev.yml', text).issues).toEqual([]);
  });
});

describe('config: utilidades', () => {
  it('fusiona mapas clave por clave y reemplaza listas', () => {
    expect(mergeLayers({ a: { x: 1, y: [1, 2] }, b: 1 }, { a: { y: [3] }, c: 2 })).toEqual({ a: { x: 1, y: [3] }, b: 1, c: 2 });
  });

  it('genera dominios', () => {
    expect(generatedDomain('c.cl', 'prod', 'web', true)).toBe('c.cl');
    expect(generatedDomain('c.cl', 'prod', 'admin', true)).toBe('admin.c.cl');
    expect(generatedDomain('c.cl', 'qa', 'web', true)).toBe('qa.c.cl');
    expect(generatedDomain('c.cl', 'qa', 'api', true)).toBe('qa-api.c.cl');
    expect(generatedDomain('c.cl', 'prod', 'site', false)).toBe('site.c.cl');
  });
});
