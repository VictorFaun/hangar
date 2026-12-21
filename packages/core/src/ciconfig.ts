/**
 * `hangar ci config` (D-116): cómo compila GitHub Actions cada unidad (sección ci: del registro) y
 * desde qué rama despliega cada entorno. Lo usa el asistente de Conectar repo del panel; después
 * `hangar ci setup` genera el workflow con esos valores, así que regenerarlo no los pierde.
 */
import { isMap, type Document } from 'yaml';
import { audited } from './audit';
import { ciBuild, CI_DEFAULTS, type CiBuild } from './ci';
import { getApp, type ConfigModel } from './config/load';
import type { RawCi, UnitType } from './config/types';
import { InvalidInputError } from './errors';
import { RE, type Ref } from './naming';
import { modelWithRegistry, readRegistryDoc, writeRegistry } from './registry';
import type { Sys } from './sys';

/** Ruta dentro del repo: relativa, sin `..` ni caracteres raros. `.` es la raíz. */
export const CI_PATH_RE = /^(\.|(?!.*\.\.)[A-Za-z0-9_@-][A-Za-z0-9._@/-]{0,199})$/;
/** Comando de una línea; sin `${{` para que GitHub no lo lea como una expresión. */
export const CI_COMMAND_RE = /^(?!.*\$\{\{)[^\r\n]{1,500}$/;

const STATIC_KEYS = ['build', 'build_command', 'output', 'working_directory'] as const;
const API_KEYS = ['working_directory', 'test_command'] as const;
type CiKey = keyof RawCi;

export interface CiConfigInput {
  /** Valores de ci:; null o "" vuelve al valor por defecto. */
  ci?: { [K in CiKey]?: RawCi[K] | null | '' };
  /** Versión de Node con que compila una web ("" = la de hangar). En APIs es también la del servidor: se cambia en el registro. */
  node?: string;
  /** Rama por entorno; "" la quita de esta unidad. */
  branches?: Record<string, string>;
}

export interface CiConfigEnv {
  env: string;
  branch?: string;
  deploy: 'auto' | 'manual';
  protected: boolean;
}

export interface CiConfigResult {
  ref: string;
  type: UnitType;
  /** Lo que dice el registro. */
  ci: RawCi;
  /** Lo que usa el workflow (con los valores por defecto). */
  effective: CiBuild;
  defaults: typeof CI_DEFAULTS;
  node: string;
  envs: CiConfigEnv[];
  changed: boolean;
}

function keysFor(type: UnitType): readonly CiKey[] {
  return type === 'api' ? API_KEYS : STATIC_KEYS;
}

function checkCi(type: UnitType, ci: NonNullable<CiConfigInput['ci']>): void {
  const allowed = keysFor(type);
  for (const [k, v] of Object.entries(ci)) {
    if (!allowed.includes(k as CiKey)) {
      throw new InvalidInputError(`ci.${k} no aplica a ${type === 'api' ? 'una API' : 'una web'} (se puede: ${allowed.join(', ')})`);
    }
    if (v === null || v === '') continue;
    if (k === 'build') {
      if (typeof v !== 'boolean') throw new InvalidInputError('ci.build debe ser true o false');
    } else if (k === 'output' || k === 'working_directory') {
      if (typeof v !== 'string' || !CI_PATH_RE.test(v)) throw new InvalidInputError(`ci.${k} inválido: una carpeta relativa al repo, sin ".." (por ejemplo dist)`);
    } else if (typeof v !== 'string' || !CI_COMMAND_RE.test(v)) {
      throw new InvalidInputError(`ci.${k} inválido: un comando de una línea, de hasta 500 caracteres y sin "\${{"`);
    }
  }
}

/** Nodo mapa en `path`, creándolo si falta o si es un valor vacío (un entorno `prod:` sin nada). */
function ensureMap(doc: Document, path: string[]): void {
  const node = doc.getIn(path, true);
  if (!isMap(node)) doc.setIn(path, doc.createNode({}));
}

function setOrDelete(doc: Document, path: string[], value: unknown): void {
  if (value === undefined || value === null || value === '') {
    if (doc.hasIn(path)) doc.deleteIn(path);
  } else {
    ensureMap(doc, path.slice(0, -1));
    doc.setIn(path, value);
  }
}

/**
 * Muestra (sin input) o cambia la configuración de CI de una unidad: `<app>` o `<proyecto>/<componente>`.
 * Valida todo y escribe el registro de una vez; no hace falta apply (ci-gate y ci setup lo leen al usarlo).
 */
export async function ciConfig(sys: Sys, model: ConfigModel, ref: Ref, input: CiConfigInput = {}): Promise<CiConfigResult> {
  const app = getApp(model, ref.app);
  if (ref.env) throw new InvalidInputError('ci config recibe la app o el componente, sin entorno');
  if (app.isProject && ref.component === undefined) {
    throw new InvalidInputError(`${app.name} es un proyecto: indica el componente (${app.components.map((c) => `${app.name}/${c}`).join(', ')})`);
  }
  if (ref.component !== undefined && !app.components.includes(ref.component)) throw new InvalidInputError(`el proyecto "${ref.app}" no tiene el componente "${ref.component}"`);
  const component = ref.component;
  const refText = component ? `${app.name}/${component}` : app.name;
  const units = (m: ConfigModel) => getApp(m, app.name).units.filter((u) => u.component === component);
  const first = units(model)[0];
  if (!first) throw new InvalidInputError(`${refText} no tiene entornos`);
  const type = first.type;

  const ci = input.ci ?? {};
  const branches = input.branches ?? {};
  checkCi(type, ci);
  if (input.node !== undefined) {
    if (type === 'api') throw new InvalidInputError('en una API la versión de Node es también la del servidor: cámbiala en el registro (hangar edit)');
    if (typeof input.node !== 'string' || (input.node !== '' && !/^[0-9]{1,3}(\.[0-9]{1,3}){0,2}$/.test(input.node))) throw new InvalidInputError(`versión de Node inválida: "${String(input.node)}" (por ejemplo 22)`);
  }
  const envNames = units(model).map((u) => u.env);
  for (const [env, branch] of Object.entries(branches)) {
    if (!envNames.includes(env)) throw new InvalidInputError(`${refText} no tiene el entorno "${env}" (tiene: ${envNames.join(', ')})`);
    if (typeof branch !== 'string' || (branch !== '' && !RE.branch.test(branch))) throw new InvalidInputError(`rama inválida para ${env}: "${String(branch)}"`);
  }

  let next = model;
  let changed = false;
  if (Object.keys(ci).length > 0 || Object.keys(branches).length > 0 || input.node !== undefined) {
    const doc = await readRegistryDoc(sys, app.name);
    const base = component ? ['components', component] : [];
    for (const [k, v] of Object.entries(ci)) setOrDelete(doc, [...base, 'ci', k], v);
    if (doc.hasIn([...base, 'ci']) && isMap(doc.getIn([...base, 'ci'], true)) && (doc.getIn([...base, 'ci'], true) as { items: unknown[] }).items.length === 0) {
      doc.deleteIn([...base, 'ci']);
    }
    if (input.node !== undefined) setOrDelete(doc, [...base, 'node'], input.node);
    for (const [env, branch] of Object.entries(branches)) {
      // La capa más específica de la unidad: el entorno de la app o el bloque del componente en ese entorno.
      setOrDelete(doc, component ? ['environments', env, component, 'branch'] : ['environments', env, 'branch'], branch);
    }
    const text = String(doc);
    next = modelWithRegistry(model, app.name, text);
    for (const [env, branch] of Object.entries(branches)) {
      const got = units(next).find((u) => u.env === env)?.branch ?? '';
      if (branch !== '' && got !== branch) throw new InvalidInputError(`la rama de ${env} sigue siendo "${got}": otra parte del registro la define`);
    }
    changed = await audited(sys, 'ci config', { ref: refText, ci: Object.keys(ci), branches, ...(input.node !== undefined ? { node: input.node } : {}) }, () => writeRegistry(sys, model, app.name, text));
  }

  const list = units(next);
  const u = list[0]!;
  const shared = getApp(next, app.name).isProject && new Set(getApp(next, app.name).units.map((x) => x.repo)).size === 1 && getApp(next, app.name).components.length > 1;
  return {
    ref: refText,
    type,
    ci: u.ci,
    effective: ciBuild(u, shared),
    defaults: CI_DEFAULTS,
    node: u.node,
    envs: list.map((x) => ({ env: x.env, ...(x.branch ? { branch: x.branch } : {}), deploy: x.deploy, protected: x.protected })),
    changed,
  };
}
