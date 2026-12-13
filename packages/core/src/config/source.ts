/** Lectura de YAML conservando posiciones, para dar errores con archivo, línea y campo. */
import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument, type Document, type Node } from 'yaml';

export type IssueLevel = 'error' | 'warning';

export interface ConfigIssue {
  level: IssueLevel;
  file: string;
  line?: number;
  col?: number;
  /** Campo con notación de puntos, por ejemplo `environments.prod.nginx.max_body_size`. */
  field?: string;
  message: string;
}

export type PathSeg = string | number;

export function fieldName(path: readonly PathSeg[]): string {
  return path
    .map((p, i) => (typeof p === 'number' ? `[${p}]` : i === 0 ? p : `.${p}`))
    .join('')
    .replace(/^\./, '');
}

export function formatIssue(i: ConfigIssue): string {
  const pos = i.line !== undefined ? `:${i.line}${i.col !== undefined ? `:${i.col}` : ''}` : '';
  const field = i.field ? `${i.field}: ` : '';
  const prefix = i.level === 'warning' ? 'aviso: ' : '';
  return `${i.file}${pos}: ${prefix}${field}${i.message}`;
}

export class YamlSource {
  readonly file: string;
  readonly doc: Document;
  readonly data: unknown;
  private readonly lc: LineCounter;

  constructor(file: string, doc: Document, lc: LineCounter) {
    this.file = file;
    this.doc = doc;
    this.lc = lc;
    this.data = doc.toJS({ maxAliasCount: 50 });
  }

  /** Posición del nodo en `path`. Con `key`, la de su clave. Si no existe, la del ancestro más cercano. */
  locate(path: readonly PathSeg[], key = false): { line: number; col: number } | undefined {
    let node: unknown = this.doc.contents;
    let pos: [number, number] | undefined = rangeOf(node);
    for (let i = 0; i < path.length; i++) {
      const seg = path[i]!;
      const last = i === path.length - 1;
      if (isMap(node)) {
        const pair = node.items.find((p) => isPair(p) && isScalar(p.key) && String(p.key.value) === String(seg));
        if (!pair) break;
        if (last && key) {
          pos = rangeOf(pair.key) ?? pos;
          break;
        }
        node = pair.value;
        pos = rangeOf(pair.value) ?? rangeOf(pair.key) ?? pos;
      } else if (isSeq(node) && typeof seg === 'number') {
        const item = node.items[seg];
        if (!item) break;
        node = item;
        pos = rangeOf(item) ?? pos;
      } else break;
    }
    if (!pos) return undefined;
    const lp = this.lc.linePos(pos[0]);
    return { line: lp.line, col: lp.col };
  }

  issue(level: IssueLevel, path: readonly PathSeg[], message: string, key = false): ConfigIssue {
    const at = this.locate(path, key);
    return {
      level,
      file: this.file,
      ...(at ? { line: at.line, col: at.col } : {}),
      ...(path.length > 0 ? { field: fieldName(path) } : {}),
      message,
    };
  }
}

function rangeOf(node: unknown): [number, number] | undefined {
  const r = (node as Node | null | undefined)?.range;
  return r ? [r[0], r[1]] : undefined;
}

/** Parsea un YAML. Los errores de sintaxis se devuelven como issues. */
export function parseYaml(file: string, text: string): { source?: YamlSource; issues: ConfigIssue[] } {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: true, uniqueKeys: true });
  const issues: ConfigIssue[] = [];
  for (const e of doc.errors) {
    const lp = e.linePos?.[0];
    issues.push({ level: 'error', file, ...(lp ? { line: lp.line, col: lp.col } : {}), message: `YAML inválido: ${e.message.split('\n')[0]}` });
  }
  if (issues.length > 0) return { issues };
  for (const w of doc.warnings) {
    const lp = w.linePos?.[0];
    issues.push({ level: 'warning', file, ...(lp ? { line: lp.line, col: lp.col } : {}), message: w.message.split('\n')[0]! });
  }
  return { source: new YamlSource(file, doc, lc), issues };
}
