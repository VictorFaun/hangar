/**
 * Migraciones de formato de configuración y estado entre versiones de hangar.
 * Cada una sube el schema_version de un tipo de documento en 1 y se registra aquí, en orden.
 * Reglas: nunca borran datos del usuario, son puras (sin E/S) y tienen pruebas.
 */
import { exampleMigration } from './900-ejemplo-puertos';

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

declare const __HANGAR_EXAMPLE_MIGRATION__: boolean | undefined;

/**
 * Migraciones registradas, en orden. La de ejemplo solo entra en un build de prueba
 * (`HANGAR_EXAMPLE_MIGRATION=1 npm run build`), para probar self-update en la VM.
 */
export const CONFIG_MIGRATIONS: readonly ConfigMigration[] = [
  ...(typeof __HANGAR_EXAMPLE_MIGRATION__ === 'boolean' && __HANGAR_EXAMPLE_MIGRATION__ ? [exampleMigration] : []),
];
