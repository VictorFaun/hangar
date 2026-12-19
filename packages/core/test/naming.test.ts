import { describe, expect, it } from 'vitest';
import {
  createPaths,
  dailyBackupName,
  dbAppUser,
  dbMigUser,
  formatRef,
  limitReqZone,
  parseEnvRef,
  parseReleaseName,
  parseRef,
  releaseName,
  snapshotName,
  unitName,
  vhostName,
} from '../src/naming';

describe('naming: referencias', () => {
  it('parsea app, proyecto y componente con y sin entorno', () => {
    expect(parseRef('api-tienda')).toEqual({ app: 'api-tienda' });
    expect(parseRef('api-tienda@qa')).toEqual({ app: 'api-tienda', env: 'qa' });
    expect(parseRef('clinica/api@qa')).toEqual({ app: 'clinica', component: 'api', env: 'qa' });
    expect(parseRef('clinica@prod')).toEqual({ app: 'clinica', env: 'prod' });
    expect(formatRef({ app: 'clinica', component: 'web', env: 'prod' })).toBe('clinica/web@prod');
  });

  it('rechaza referencias manipuladas', () => {
    for (const bad of ['../etc', 'Api@qa', 'a@b@c', 'app@', 'app/../x@qa', 'app;rm -rf /', 'x/y/z', 'clinica/api-x@qa', '']) {
      expect(() => parseRef(bad), bad).toThrow();
    }
  });

  it('exige entorno cuando se pide', () => {
    expect(() => parseEnvRef('api-tienda')).toThrow(/falta el entorno/);
  });
});

describe('naming: nombres', () => {
  it('arma unidad, vhost y zona limit_req', () => {
    expect(unitName({ app: 'api-tienda' })).toBe('api-tienda');
    expect(unitName({ app: 'clinica', component: 'api' })).toBe('clinica-api');
    expect(vhostName({ app: 'api-tienda', env: 'prod' })).toBe('api-tienda-prod');
    expect(vhostName({ app: 'clinica', component: 'api', env: 'qa' })).toBe('clinica-api-qa');
    expect(limitReqZone({ app: 'api-tienda', env: 'prod' })).toBe('hangar_api_tienda_prod');
  });

  it('arma releases en UTC', () => {
    const r = releaseName('a1b2c3d4e5f6', new Date(Date.UTC(2026, 11, 13, 18, 30, 5)));
    expect(r).toBe('20261213-183005-a1b2c3d');
    expect(parseReleaseName(r).date.toISOString()).toBe('2026-12-13T18:30:05.000Z');
    expect(() => releaseName('zzz')).toThrow();
  });

  it('arma usuarios MySQL y recorta los largos', () => {
    expect(dbAppUser('tienda_qa')).toBe('tienda_qa_app');
    expect(dbMigUser('tienda_qa')).toBe('tienda_qa_mig');
    const long = 'una_base_de_datos_con_nombre_largo';
    const app = dbAppUser(long);
    expect(app.length).toBe(32);
    expect(app.startsWith('una_base_de_datos_con_n_')).toBe(true);
    expect(app.endsWith('_app')).toBe(true);
    expect(dbMigUser(long).slice(0, 28)).toBe(app.slice(0, 28));
    // 28 caracteres justos: no se recorta
    expect(dbAppUser('a'.repeat(28))).toBe(`${'a'.repeat(28)}_app`);
    expect(dbAppUser('a'.repeat(29)).length).toBe(32);
  });

  it('arma nombres de backups', () => {
    expect(snapshotName('20261213-183005-a1b2c3d')).toBe('pre-20261213-183005-a1b2c3d.sql.gz');
    expect(dailyBackupName({ year: 2026, month: 12, day: 3 })).toBe('20261203.sql.gz');
  });
});

describe('naming: rutas', () => {
  const p = createPaths('/');
  it('rutas de apps solas y de proyectos', () => {
    expect(p.envDir({ app: 'api-tienda', env: 'prod' })).toBe('/srv/hangar/apps/api-tienda/prod');
    expect(p.envDir({ app: 'clinica', component: 'api', env: 'qa' })).toBe('/srv/hangar/apps/clinica/qa/api');
    expect(p.releaseDir({ app: 'clinica', component: 'web', env: 'qa' }, '20261213-183005-a1b2c3d')).toBe(
      '/srv/hangar/apps/clinica/qa/web/releases/20261213-183005-a1b2c3d',
    );
    expect(p.envFile({ app: 'api-tienda', env: 'prod' })).toBe('/srv/hangar/apps/api-tienda/prod/shared/.env');
    expect(p.envMigrateFile({ app: 'api-tienda', env: 'prod' })).toBe('/srv/hangar/apps/api-tienda/prod/shared/.env.migrate');
    expect(p.backupEnvDir({ app: 'clinica', component: 'api', env: 'prod' })).toBe('/var/backups/hangar/clinica-api/prod');
  });

  it('rutas del sistema', () => {
    expect(p.vhostFile('api-tienda-prod')).toBe('/etc/nginx/sites-available/hangar-api-tienda-prod.conf');
    expect(p.vhostLink('api-tienda-prod')).toBe('/etc/nginx/sites-enabled/hangar-api-tienda-prod.conf');
    expect(p.stateFile).toBe('/var/lib/hangar/state.json');
    expect(p.appFile('clinica')).toBe('/etc/hangar/apps/clinica.yml');
    expect(() => p.appFile('../x')).toThrow();
    expect(() => p.releaseDir({ app: 'a', env: 'b' }, '../../etc')).toThrow();
  });
});
