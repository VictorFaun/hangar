/** Salida del CLI: texto en español para personas o JSON estable con --json. */
import { stringify } from 'yaml';

export interface Output {
  json: boolean;
  /** Línea para personas (se omite en modo JSON). */
  info(msg: string): void;
  /** Aviso (stderr). */
  warn(msg: string): void;
  /** Error (stderr). */
  error(msg: string): void;
  /** Resultado: JSON en modo --json; en texto, lo que diga `human`. */
  result(data: unknown, human?: (data: unknown) => string | void): void;
  yaml(data: unknown): string;
  table(rows: Record<string, unknown>[], columns: { key: string; label: string }[]): string;
}

export function createOutput(json: boolean): Output {
  return {
    json,
    info(msg) {
      if (!json) process.stdout.write(`${msg}\n`);
    },
    warn(msg) {
      process.stderr.write(`aviso: ${msg}\n`);
    },
    error(msg) {
      process.stderr.write(`error: ${msg}\n`);
    },
    result(data, human) {
      if (json) {
        process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
        return;
      }
      if (human) {
        const text = human(data);
        if (typeof text === 'string' && text.length > 0) process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
      } else {
        process.stdout.write(stringify(data));
      }
    },
    yaml(data) {
      return stringify(data, { lineWidth: 0 });
    },
    table(rows, columns) {
      const widths = columns.map((c) => Math.max(c.label.length, ...rows.map((r) => String(r[c.key] ?? '').length)));
      const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd();
      return [line(columns.map((c) => c.label)), ...rows.map((r) => line(columns.map((c) => String(r[c.key] ?? ''))))].join('\n');
    },
  };
}
