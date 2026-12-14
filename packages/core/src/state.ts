/**
 * state.json: lo que el YAML no dice (puertos, releases, último deploy y healthcheck).
 * Se escribe de forma atómica (temporal + rename) y bajo un candado global, porque
 * deploys de distintos entornos pueden actualizarlo a la vez.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { HangarError } from './errors';
import { readText } from './fsx';
import { migrateData, SCHEMA_VERSION } from './schema-version';
import type { Sys } from './sys';

export interface ReleaseMeta {
  commit: string;
  branch?: string;
  repo?: string;
  created_at: string;
  /** Entorno de origen si llegó por promote. */
  promoted_from?: string;
}

export interface DeployRecord {
  release: string;
  commit?: string;
  branch?: string;
  at: string;
  result: 'ok' | 'reverted' | 'failed' | 'migration_failed';
  origin: string;
  actor: string;
  duration_ms?: number;
  message?: string;
  kind?: 'deploy' | 'promote' | 'rollback';
}

export interface UnitState {
  ref?: string;
  port?: number;
  current?: string;
  /** Releases activas antes de la actual, la más reciente primero. */
  previous?: string[];
  releases?: Record<string, ReleaseMeta>;
  last_deploy?: DeployRecord;
  deploys?: DeployRecord[];
  last_health?: { at: string; ok: boolean; status?: number; message?: string };
  paused?: boolean;
  /** Base que hangar provisionó para la unidad. */
  database?: string;
  /** La base ya existía cuando hangar la adoptó: nunca se borra. */
  db_adopted?: boolean;
  /** Certificado reutilizado de otra instalación (ruta de live/<nombre>). */
  cert_name?: string;
  /** El certificado de cert_name es de hangar (renombrado en project merge/split): se borra con la unidad. */
  cert_owned?: boolean;
  created_at?: string;
  applied_at?: string;
}

export interface State {
  schema_version: number;
  units: Record<string, UnitState>;
}

export function emptyState(): State {
  return { schema_version: SCHEMA_VERSION.state, units: {} };
}

/** Lee state.json (sin candado). */
export async function readState(sys: Sys): Promise<State> {
  const text = await readText(sys.paths.stateFile);
  if (text === undefined || text.trim() === '') return emptyState();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HangarError(`state.json está dañado (${sys.paths.stateFile}): no es JSON válido`);
  }
  const migrated = migrateData('state', data as State, 'state.json').data;
  migrated.units ??= {};
  return migrated;
}

async function writeStateFile(sys: Sys, state: State): Promise<void> {
  const file = sys.paths.stateFile;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.state.${randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o660 });
  await fs.chmod(tmp, 0o660);
  await fs.rename(tmp, file);
}

/**
 * Lee, modifica y escribe state.json bajo candado. En --dry-run la función corre
 * sobre una copia y no se escribe nada.
 */
export async function updateState<T>(sys: Sys, fn: (state: State) => T | Promise<T>): Promise<T> {
  if (sys.dryRun) return fn(await readState(sys));
  const file = sys.paths.stateFile;
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.access(file);
  } catch {
    await writeStateFile(sys, emptyState());
  }
  const release = await lockfile.lock(file, { retries: { retries: 50, minTimeout: 50, maxTimeout: 500 }, stale: 30_000, realpath: false });
  try {
    const state = await readState(sys);
    const result = await fn(state);
    state.schema_version = SCHEMA_VERSION.state;
    await writeStateFile(sys, state);
    return result;
  } finally {
    await release();
  }
}

export function unitState(state: State, vhost: string): UnitState {
  state.units[vhost] ??= {};
  return state.units[vhost];
}

/**
 * Puerto de una unidad (especificación 4): fijo si el YAML lo dice; con `auto`, el que ya tenga
 * en state.json o el primer libre del rango que además no esté escuchando.
 */
export function allocatePort(
  state: State,
  vhost: string,
  wanted: number | 'auto',
  range: [number, number],
  reservedFixed: Set<number>,
  listening: Set<number>,
): number {
  const u = unitState(state, vhost);
  const taken = new Set<number>();
  for (const [name, other] of Object.entries(state.units)) if (name !== vhost && other.port) taken.add(other.port);
  if (typeof wanted === 'number') {
    const owner = Object.entries(state.units).find(([name, o]) => name !== vhost && o.port === wanted);
    if (owner) throw new HangarError(`el puerto ${wanted} ya lo usa ${owner[0]}`);
    u.port = wanted;
    return wanted;
  }
  if (u.port && !reservedFixed.has(u.port)) return u.port;
  for (let p = range[0]; p <= range[1]; p++) {
    if (taken.has(p) || reservedFixed.has(p) || listening.has(p)) continue;
    u.port = p;
    return p;
  }
  throw new HangarError(`no quedan puertos libres en el rango ${range[0]}-${range[1]}`);
}

/** Libera el estado de una unidad (al quitar un entorno su puerto queda libre). */
export function dropUnit(state: State, vhost: string): void {
  delete state.units[vhost];
}

/** Agrega un registro de deploy al historial (últimos 50). */
export function pushDeploy(u: UnitState, record: DeployRecord): void {
  u.last_deploy = record;
  u.deploys = [record, ...(u.deploys ?? [])].slice(0, 50);
}
