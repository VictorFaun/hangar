import { describe, expect, it } from 'vitest';
import { applyDatabaseOptions, parseEnvOption } from '../src/commands/registry';

describe('hangar new: opciones', () => {
  it('--env con un solo entorno y --database para elegir la base', () => {
    const envs = ['prod=api.tienda.cl:main', 'qa=qa-api.tienda.cl'].map(parseEnvOption);
    expect(applyDatabaseOptions(envs, ['prod=tienda_api'])).toEqual([
      { name: 'prod', domain: 'api.tienda.cl', branch: 'main', database: 'tienda_api' },
      { name: 'qa', domain: 'qa-api.tienda.cl' },
    ]);
    expect(applyDatabaseOptions(envs)).toEqual(envs);
  });

  it('rechaza --database mal escrito o de un entorno que no está en --env', () => {
    const envs = [parseEnvOption('prod=api.tienda.cl')];
    expect(() => applyDatabaseOptions(envs, ['tienda_api'])).toThrow(/--database inválido/);
    expect(() => applyDatabaseOptions(envs, ['demo=tienda_demo'])).toThrow(/no hay un entorno demo/);
  });
});
