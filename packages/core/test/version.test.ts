import { describe, expect, it } from 'vitest';
import { compareVersions, isValidVersion, parseVersion, VERSION } from '../src/version';

describe('version', () => {
  it('usa la versión de desarrollo fuera del paquete', () => {
    expect(VERSION).toBe('0.0.0-dev');
  });

  it('parsea versiones con y sin v', () => {
    expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion('1.0.0-rc.1')).toEqual({ major: 1, minor: 0, patch: 0, pre: 'rc.1' });
    expect(isValidVersion('1.2')).toBe(false);
    expect(() => parseVersion('latest')).toThrow(/Versión inválida/);
  });

  it('compara versiones', () => {
    expect(compareVersions('1.2.3', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', 'v1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
  });
});
