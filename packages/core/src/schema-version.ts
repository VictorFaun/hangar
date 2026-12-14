/**
 * schema_version de server.yml, registros y state.json (especificación, sección 13).
 * Las migraciones viven en `migrations/` en la raíz del repo y se registran en `migrations/index.ts`.
 */
import { InvalidInputError } from './errors';
import { CONFIG_MIGRATIONS, type ConfigMigration, type MigrationKind } from '../../../migrations/index';

export type { ConfigMigration, MigrationKind };
export { CONFIG_MIGRATIONS };

/** schema_version que alcanza un tipo de documento con estas migraciones. */
export function targetVersion(kind: MigrationKind, migrations: readonly ConfigMigration[] = CONFIG_MIGRATIONS): number {
  return Math.max(1, ...migrations.filter((m) => m[kind]).map((m) => m.to));
}

/** Versión de formato que escribe y entiende esta versión de hangar. */
export const SCHEMA_VERSION: Record<MigrationKind, number> = {
  server: Math.max(1, ...CONFIG_MIGRATIONS.filter((m) => m.server).map((m) => m.to)),
  app: Math.max(1, ...CONFIG_MIGRATIONS.filter((m) => m.app).map((m) => m.to)),
  state: Math.max(1, ...CONFIG_MIGRATIONS.filter((m) => m.state).map((m) => m.to)),
};

export interface MigratedData<T> {
  data: T;
  from: number;
  to: number;
  applied: string[];
}

/**
 * Lleva un documento a la versión actual aplicando las migraciones en orden.
 * Rechaza documentos de una versión más nueva que la conocida.
 */
export function migrateData<T>(kind: MigrationKind, input: T, label: string, migrations: readonly ConfigMigration[] = CONFIG_MIGRATIONS): MigratedData<T> {
  const target = targetVersion(kind, migrations);
  const obj = input as Record<string, unknown>;
  const rawVersion = obj && typeof obj === 'object' ? obj.schema_version : undefined;
  const from = rawVersion === undefined ? 1 : Number(rawVersion);
  if (!Number.isInteger(from) || from < 1) throw new InvalidInputError(`${label}: schema_version inválido (${String(rawVersion)})`);
  if (from > target) {
    throw new InvalidInputError(`${label}: schema_version ${from} es más nuevo que el que conoce esta versión de hangar (${target}). Actualiza hangar.`);
  }
  let data: unknown = input;
  let version = from;
  const applied: string[] = [];
  while (version < target) {
    const m = migrations.find((x) => x.from === version && x[kind]);
    if (!m) throw new Error(`falta la migración de ${kind} desde schema_version ${version}`);
    data = m[kind]!(structuredClone(data) as Record<string, unknown>);
    (data as Record<string, unknown>).schema_version = m.to;
    version = m.to;
    applied.push(m.id);
  }
  return { data: data as T, from, to: version, applied };
}
