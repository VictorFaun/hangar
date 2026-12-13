/**
 * Migraciones de formato de configuración y estado entre versiones de hangar.
 * Cada una sube el schema_version de un tipo de documento en 1 y se registra aquí, en orden.
 * Reglas: nunca borran datos del usuario, son puras (sin E/S) y tienen pruebas.
 */
export type MigrationKind = 'server' | 'app' | 'state';

export interface ConfigMigration {
  /** Identificador `NNN-descripcion`, igual al nombre del archivo. */
  id: string;
  from: number;
  to: number;
  description: string;
  server?: (doc: Record<string, unknown>) => Record<string, unknown>;
  app?: (doc: Record<string, unknown>) => Record<string, unknown>;
  state?: (doc: Record<string, unknown>) => Record<string, unknown>;
}

export const CONFIG_MIGRATIONS: readonly ConfigMigration[] = [];
