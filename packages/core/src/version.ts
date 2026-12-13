declare const __HANGAR_VERSION__: string | undefined;

/** Versión de hangar. esbuild la fija al empaquetar; en pruebas vale "0.0.0-dev". */
export const VERSION: string = typeof __HANGAR_VERSION__ === 'string' ? __HANGAR_VERSION__ : '0.0.0-dev';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  pre?: string;
}

export function parseVersion(input: string): SemVer {
  const m = SEMVER.exec(input.replace(/^v/, ''));
  if (!m) throw new Error(`Versión inválida: ${input}`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), ...(m[4] ? { pre: m[4] } : {}) };
}

export function isValidVersion(input: string): boolean {
  return SEMVER.test(input.replace(/^v/, ''));
}

/** Compara dos versiones semánticas. Devuelve <0, 0 o >0. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (x.major !== y.major) return x.major - y.major;
  if (x.minor !== y.minor) return x.minor - y.minor;
  if (x.patch !== y.patch) return x.patch - y.patch;
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}
