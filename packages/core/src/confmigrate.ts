/**
 * Migraciones de configuración en disco (especificación 13, paso 5 de self-update): lleva
 * server.yml, los registros y state.json al schema_version de esta versión. En los YAML solo
 * se tocan los nodos que cambian, así se conservan los comentarios del usuario.
 */
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument, type Document } from 'yaml';
import { commitEtc } from './gitconfig';
import { listDir, readText, writeFile } from './fsx';
import { CONFIG_MIGRATIONS, migrateData, type ConfigMigration, type MigrationKind } from './schema-version';
import { updateState } from './state';
import type { Sys } from './sys';

export interface FileMigration {
  file: string;
  kind: MigrationKind;
  from: number;
  to: number;
  applied: string[];
}

export interface ConfigMigrationReport {
  files: FileMigration[];
  committed: boolean;
}

type Plain = Record<string, unknown>;

function isPlain(v: unknown): v is Plain {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Aplica sobre el documento solo las diferencias entre `before` y `after`. */
export function syncDocument(doc: Document, before: unknown, after: unknown, at: string[] = []): void {
  if (isPlain(before) && isPlain(after) && (at.length === 0 || doc.hasIn(at))) {
    for (const k of Object.keys(before)) if (!(k in after)) doc.deleteIn([...at, k]);
    for (const [k, v] of Object.entries(after)) {
      if (!(k in before)) doc.setIn([...at, k], v);
      else syncDocument(doc, before[k], v, [...at, k]);
    }
    return;
  }
  if (isDeepStrictEqual(before, after)) return;
  if (at.length === 0) doc.contents = doc.createNode(after) as Document['contents'];
  else doc.setIn(at, after);
}

/** Migra un texto YAML. Devuelve el texto nuevo o undefined si no hay nada que migrar. */
export function migrateYamlText(kind: MigrationKind, text: string, label: string, migrations: readonly ConfigMigration[] = CONFIG_MIGRATIONS): { text: string; result: FileMigration } | undefined {
  const doc = parseDocument(text);
  const before = doc.toJS() as Plain;
  const r = migrateData(kind, before, label, migrations);
  if (r.applied.length === 0) return undefined;
  syncDocument(doc, before, r.data);
  return { text: doc.toString(), result: { file: label, kind, from: r.from, to: r.to, applied: r.applied } };
}

async function yamlFiles(sys: Sys): Promise<{ file: string; kind: MigrationKind }[]> {
  const apps = (await listDir(sys.paths.appsDir)).filter((n) => n.endsWith('.yml')).sort();
  return [{ file: sys.paths.serverYml, kind: 'server' }, ...apps.map((n) => ({ file: path.join(sys.paths.appsDir, n), kind: 'app' as const }))];
}

/** Migraciones pendientes sin escribir nada (para self-update --check). */
export async function pendingConfigMigrations(sys: Sys, migrations: readonly ConfigMigration[] = CONFIG_MIGRATIONS): Promise<FileMigration[]> {
  const out: FileMigration[] = [];
  for (const { file, kind } of await yamlFiles(sys)) {
    const text = await readText(file);
    if (text === undefined) continue;
    const m = migrateYamlText(kind, text, path.relative(sys.paths.etc, file), migrations);
    if (m) out.push(m.result);
  }
  const stateText = await readText(sys.paths.stateFile);
  if (stateText?.trim()) {
    const r = migrateData('state', JSON.parse(stateText) as Plain, 'state.json', migrations);
    if (r.applied.length > 0) out.push({ file: 'state.json', kind: 'state', from: r.from, to: r.to, applied: r.applied });
  }
  return out;
}

/** Migra en disco y hace commit en /etc/hangar. Idempotente. */
export async function migrateConfigFiles(sys: Sys, migrations: readonly ConfigMigration[] = CONFIG_MIGRATIONS): Promise<ConfigMigrationReport> {
  const files: FileMigration[] = [];
  for (const { file, kind } of await yamlFiles(sys)) {
    const text = await readText(file);
    if (text === undefined) continue;
    const m = migrateYamlText(kind, text, path.relative(sys.paths.etc, file), migrations);
    if (!m) continue;
    await writeFile(sys, file, m.text, { mode: 0o644 });
    files.push(m.result);
  }
  const stateText = await readText(sys.paths.stateFile);
  if (stateText?.trim()) {
    const r = migrateData('state', JSON.parse(stateText) as Plain, 'state.json', migrations);
    if (r.applied.length > 0) {
      // readState ya migra al leer: basta con reescribirlo bajo el candado.
      await updateState(sys, () => undefined);
      files.push({ file: 'state.json', kind: 'state', from: r.from, to: r.to, applied: r.applied });
    }
  }
  const yamlChanged = files.some((f) => f.kind !== 'state');
  const committed = yamlChanged ? await commitEtc(sys, `hangar: migración de configuración (${[...new Set(files.flatMap((f) => f.applied))].join(', ')})`) : false;
  return { files, committed };
}
