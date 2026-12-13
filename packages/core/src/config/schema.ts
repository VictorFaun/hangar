/** Validación con JSON Schema (ajv) y traducción de los errores al español. */
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';
import appSchema from '../../../../schema/app.schema.json';
import serverSchema from '../../../../schema/server.schema.json';
import type { ConfigIssue, PathSeg, YamlSource } from './source';

const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
ajv.addSchema(appSchema);
ajv.addSchema(serverSchema);

function compiled(ref: string): ValidateFunction {
  const fn = ajv.getSchema(ref);
  if (!fn) throw new Error(`schema no encontrado: ${ref}`);
  return fn;
}

const validators = {
  app: compiled('app.schema.json#/definitions/app'),
  project: compiled('app.schema.json#/definitions/project'),
  server: compiled('server.schema.json'),
};

export type SchemaKind = keyof typeof validators;

const TYPE_NAMES: Record<string, string> = {
  string: 'texto',
  integer: 'un número entero',
  number: 'un número',
  boolean: 'true o false',
  object: 'un bloque (mapa)',
  array: 'una lista',
  null: 'vacío',
};

/** Mensajes de formato por definición del schema. */
const PATTERN_MESSAGES: Record<string, string> = {
  name: 'nombre inválido (minúsculas, números y guiones; empieza con letra; máximo 31)',
  componentName: 'nombre de componente inválido (minúsculas y números; máximo 16)',
  hostname: 'dominio inválido (minúsculas, por ejemplo api.tienda.cl)',
  repo: 'repo inválido (usa usuario/repo)',
  branch: 'rama inválida',
  database: 'nombre de base inválido (minúsculas, números y _; empieza con letra)',
  size: 'tamaño inválido (por ejemplo 10m o 200m)',
  duration: 'duración inválida (por ejemplo 60s o 5m)',
  urlPath: 'ruta inválida (debe empezar con /, sin espacios ni comillas)',
  command: 'comando inválido (una sola línea)',
  ipOrCidr: 'IP o rango inválido (por ejemplo 200.1.2.3 o 10.0.0.0/8)',
  headerValue: 'valor de header inválido (sin comillas, ;, llaves ni saltos de línea)',
  rateLimit: 'límite inválido (por ejemplo 20r/s o 300r/m)',
  node: 'versión de Node inválida (por ejemplo 24 o 24.1.0)',
  healthcheck: 'ruta inválida (debe empezar con /)',
  publicConfigPath: 'ruta inválida (relativa, terminada en .json, sin ..)',
  hour: 'hora inválida (formato HH:MM)',
  ip: 'IP inválida',
};

const ONEOF_MESSAGES: Record<string, string> = {
  port: 'debe ser auto o un número entre 1024 y 65535',
  corsOrigins: 'debe ser auto o una lista de orígenes (https://dominio)',
  public_ip: 'debe ser una IP o una lista de IPs',
};

function pointerToPath(pointer: string): PathSeg[] {
  if (pointer === '') return [];
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'))
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

function getAt(data: unknown, path: PathSeg[]): unknown {
  let cur = data;
  for (const p of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p as string];
  }
  return cur;
}

function definitionOf(schemaPath: string): string | undefined {
  const m = /#\/definitions\/([A-Za-z]+)\/[a-zA-Z]+$/.exec(schemaPath);
  return m?.[1];
}

function show(v: unknown): string {
  return typeof v === 'string' ? `"${v}"` : JSON.stringify(v);
}

/** Valida datos contra un schema y devuelve issues con línea y campo. */
export function validateSchema(kind: SchemaKind, source: YamlSource, data: unknown = source.data, skipPrefixes: PathSeg[][] = []): ConfigIssue[] {
  const validate = validators[kind];
  if (validate(data)) return [];
  const errors = (validate.errors ?? []) as ErrorObject[];

  // Los oneOf generan errores por cada rama: se reemplazan por un mensaje único.
  const oneOfPaths = errors.filter((e) => e.keyword === 'oneOf').map((e) => e.instancePath);
  const issues: ConfigIssue[] = [];
  const seen = new Set<string>();

  const skipped = (path: PathSeg[]) => skipPrefixes.some((pre) => pre.every((p, i) => path[i] === p));

  for (const e of errors) {
    const path = pointerToPath(e.instancePath);
    if (skipped(path)) continue;
    if (e.keyword === 'if' || e.keyword === 'propertyNames' || e.keyword === 'allOf') continue;
    if (e.keyword !== 'oneOf' && oneOfPaths.some((p) => e.instancePath === p || e.instancePath.startsWith(p + '/'))) continue;

    let issue: ConfigIssue;
    const propertyName = (e as ErrorObject & { propertyName?: string }).propertyName;
    if (propertyName !== undefined) {
      const fieldPath = [...path, propertyName];
      if (skipped(fieldPath)) continue;
      issue =
        e.keyword === 'enum'
          ? source.issue('error', fieldPath, 'campo desconocido', true)
          : source.issue('error', fieldPath, `nombre inválido: "${propertyName}"`, true);
    } else {
      switch (e.keyword) {
        case 'required': {
          const missing = (e.params as { missingProperty: string }).missingProperty;
          issue = source.issue('error', path, `falta el campo obligatorio "${missing}"`);
          issue.field = [...path, missing].join('.');
          break;
        }
        case 'additionalProperties': {
          const extra = (e.params as { additionalProperty: string }).additionalProperty;
          if (skipped([...path, extra])) continue;
          issue = source.issue('error', [...path, extra], 'campo desconocido', true);
          break;
        }
        case 'type': {
          const t = (e.params as { type: string | string[] }).type;
          const names = (Array.isArray(t) ? t : [t]).map((x) => TYPE_NAMES[x] ?? x);
          issue = source.issue('error', path, `debe ser ${names.join(' o ')}`);
          break;
        }
        case 'enum':
        case 'const': {
          const allowed = e.keyword === 'enum' ? (e.params as { allowedValues: unknown[] }).allowedValues : [(e.params as { allowedValue: unknown }).allowedValue];
          issue = source.issue('error', path, `valor inválido ${show(getAt(data, path))}; opciones: ${allowed.map(String).join(', ')}`);
          break;
        }
        case 'pattern': {
          const def = definitionOf(e.schemaPath);
          const msg = (def && PATTERN_MESSAGES[def]) ?? 'formato inválido';
          issue = source.issue('error', path, `${msg}: ${show(getAt(data, path))}`);
          break;
        }
        case 'oneOf': {
          const def = definitionOf(e.schemaPath) ?? String(path[path.length - 1] ?? '');
          const last = String(path[path.length - 1] ?? '');
          const msg = ONEOF_MESSAGES[def] ?? ONEOF_MESSAGES[last] ?? (last === 'port' ? ONEOF_MESSAGES.port! : last === 'cors_origins' ? ONEOF_MESSAGES.corsOrigins! : 'valor inválido');
          issue = source.issue('error', path, `${msg}: ${show(getAt(data, path))}`);
          break;
        }
        case 'minimum':
        case 'maximum':
        case 'exclusiveMinimum':
        case 'exclusiveMaximum': {
          const p = e.params as { comparison: string; limit: number };
          issue = source.issue('error', path, `debe ser ${p.comparison} ${p.limit}`);
          break;
        }
        case 'minProperties':
          issue = source.issue('error', path, 'no puede estar vacío');
          break;
        case 'minItems':
        case 'maxItems': {
          const lim = (e.params as { limit: number }).limit;
          issue = source.issue('error', path, e.keyword === 'minItems' ? `debe tener al menos ${lim} elementos` : `debe tener como máximo ${lim} elementos`);
          break;
        }
        case 'uniqueItems':
          issue = source.issue('error', path, 'tiene valores repetidos');
          break;
        case 'minLength':
          issue = source.issue('error', path, 'no puede estar vacío');
          break;
        case 'maxLength':
          issue = source.issue('error', path, 'es demasiado largo');
          break;
        default:
          issue = source.issue('error', path, e.message ?? 'valor inválido');
      }
    }
    const key = `${issue.field}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(issue);
  }
  return issues;
}
