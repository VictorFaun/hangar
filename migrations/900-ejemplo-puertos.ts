/**
 * Migración de ejemplo (no registrada en las versiones publicadas): muestra el formato y se usa
 * en las pruebas y en el build de prueba de self-update (HANGAR_EXAMPLE_MIGRATION=1).
 * server.yml 1 → 2: escribe de forma explícita el rango de puertos por defecto si no estaba.
 * Registros y state.json 1 → 2: sin cambios de contenido, solo suben de versión.
 */
import type { ConfigMigration } from './index';

export const exampleMigration: ConfigMigration = {
  id: '900-ejemplo-puertos',
  from: 1,
  to: 2,
  description: 'rango de puertos explícito en server.yml',
  server: (doc) => {
    const ports = (doc.ports ?? {}) as Record<string, unknown>;
    if (ports.range === undefined) doc.ports = { ...ports, range: [3001, 3999] };
    return doc;
  },
  app: (doc) => doc,
  state: (doc) => doc,
};
