/**
 * Convivencia con lo que ya hay en el servidor (D-099): hangar solo toca lo que creó él.
 * Una base de MySQL, una carpeta en /srv/hangar/apps o un vhost que no son de hangar no se usan
 * ni se cambian, salvo que el usuario lo pida explícitamente (`apply --takeover`).
 */
import * as fs from 'node:fs/promises';
import type { ConfigModel } from './config/load';
import { exists, lookupUid } from './fsx';
import { dbAppUser, dbMigUser, parseRef, RE } from './naming';
import { APPS_USER } from './pm2';
import { databaseExists, existingUsers } from './mysql';
import type { State } from './state';
import type { Sys } from './sys';

/** La base la provisionó hangar para alguna unidad (o la adoptó a pedido). */
export function databaseOwned(state: State, database: string): boolean {
  return Object.values(state.units).some((u) => u.database === database);
}

/** La app tiene alguna unidad en state.json. */
function appInState(state: State, app: string): boolean {
  return Object.values(state.units).some((u) => {
    if (!u.ref) return false;
    try {
      return parseRef(u.ref).app === app;
    } catch {
      return false;
    }
  });
}

export interface ForeignDatabase {
  /** La base existe en MySQL y no es de hangar. */
  database: boolean;
  /** Usuarios `<base>_app` / `<base>_mig` que existen y no son de hangar. */
  users: string[];
}

/** Qué parte de una base (y sus usuarios) ya existe fuera de hangar. Undefined si nada. */
export async function foreignDatabase(sys: Sys, state: State, database: string): Promise<ForeignDatabase | undefined> {
  if (databaseOwned(state, database)) return undefined;
  const db = await databaseExists(sys, database);
  const have = await existingUsers(sys, [dbAppUser(database), dbMigUser(database)]);
  const users = [...new Set([...have].map((x) => x.split('@')[0]!))];
  if (!db && users.length === 0) return undefined;
  return { database: db, users };
}

/**
 * La carpeta /srv/hangar/apps/<app> existe y no es de hangar: no está en state.json y su dueño no es
 * el usuario hangar-apps. Si no se puede saber el uid de apps, no se bloquea.
 */
export async function foreignAppDir(sys: Sys, state: State, app: string): Promise<string | undefined> {
  const dir = sys.paths.appDir(app);
  if (!(await exists(dir)) || appInState(state, app)) return undefined;
  const uid = await lookupUid(sys, APPS_USER);
  if (uid === undefined) return undefined;
  const st = await fs.stat(dir).catch(() => undefined);
  if (!st || st.uid === uid) return undefined;
  return dir;
}

/** Nombre de app libre para sugerir: `<app>-2`, `<app>-3`… */
export async function suggestAppName(sys: Sys, model: ConfigModel, state: State, app: string): Promise<string> {
  for (let i = 2; i < 100; i++) {
    const candidate = `${app.slice(0, 31 - String(i).length - 1)}-${i}`;
    if (!RE.name.test(candidate) || model.apps.has(candidate)) continue;
    if ((await foreignAppDir(sys, state, candidate)) === undefined && !(await exists(sys.paths.appDir(candidate)))) return candidate;
  }
  return `${app}-nueva`;
}

/** Bases que usa el registro (cualquier app o entorno). */
function registryDatabases(model: ConfigModel): Set<string> {
  const out = new Set<string>();
  for (const a of model.apps.values()) for (const u of a.units) if (u.database) out.add(u.database);
  return out;
}

/**
 * Base libre a partir de `wanted`: si ya la usa el registro o existe en MySQL fuera de hangar,
 * prueba `<wanted>_2`, `<wanted>_3`… Si MySQL no responde (módulo apagado), solo mira el registro.
 */
export async function freeDatabaseName(sys: Sys, model: ConfigModel, state: State, wanted: string, taken: Set<string> = new Set()): Promise<string> {
  const used = new Set([...registryDatabases(model), ...taken]);
  for (let i = 1; i < 100; i++) {
    const suffix = i === 1 ? '' : `_${i}`;
    const candidate = `${wanted.slice(0, 64 - suffix.length)}${suffix}`;
    if (used.has(candidate)) continue;
    let foreign: ForeignDatabase | undefined;
    try {
      foreign = await foreignDatabase(sys, state, candidate);
    } catch {
      foreign = undefined;
    }
    if (!foreign) return candidate;
  }
  throw new Error(`no hay un nombre de base libre a partir de ${wanted}`);
}
