/**
 * Contexto de ejecución de core: rutas, ejecutor de comandos, modo --dry-run,
 * registro de cambios y salida para personas.
 */
import { resolve4, resolve6 } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeCommand, isRootProcess, RealRunner, type ExecOptions, type ExecResult, type Runner, CommandError } from './exec';
import { createPaths, type Paths } from './naming';

export type Origin = 'cli' | 'ci' | 'panel' | 'cron';

/** Un cambio hecho (o que se haría con --dry-run). */
export interface Change {
  action: 'write' | 'mkdir' | 'symlink' | 'remove' | 'move' | 'exec' | 'chmod' | 'sql' | 'other';
  target: string;
  detail?: string;
  diff?: string;
}

export interface Logger {
  /** Paso de una operación ("Creando carpetas…"). */
  step(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  debug(msg: string): void;
  /** Se llama con cada cambio registrado. */
  change?(c: Change): void;
}

export const silentLogger: Logger = { step() {}, info() {}, warn() {}, debug() {} };

export interface MailMessage {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface Net {
  fetch: typeof fetch;
  resolveHost(host: string): Promise<string[]>;
  localAddresses(): string[];
  /** Envía un email por SMTP (alertas). */
  sendMail(msg: MailMessage): Promise<void>;
}

export interface Sys {
  paths: Paths;
  runner: Runner;
  dryRun: boolean;
  log: Logger;
  /** Cambios hechos o planificados en esta ejecución. */
  changes: Change[];
  now(): Date;
  isRoot: boolean;
  /** Carpeta del paquete instalado de hangar (templates/, installer/, schema/, migrations/). */
  packageDir: string;
  origin: Origin;
  /** Usuario que origina la acción (para la auditoría). */
  actor: string;
  /** IP de quien origina la acción, si se conoce (acciones desde el panel). */
  ip?: string;
  net: Net;
  /** Usuarios y grupos del sistema (para chown). Se cargan de <root>/etc/passwd y group. */
  sleep(ms: number): Promise<void>;
}

export function record(sys: Sys, c: Change): void {
  sys.changes.push(c);
  sys.log.change?.(c);
}

/** Ejecuta un comando que cambia algo. En --dry-run solo lo registra. */
export async function mutate(sys: Sys, file: string, args: readonly string[], opts: ExecOptions = {}, detail?: string): Promise<ExecResult> {
  const command = describeCommand(file, args);
  record(sys, { action: 'exec', target: command, ...(opts.user ? { detail: `como ${opts.user}${detail ? `; ${detail}` : ''}` } : detail ? { detail } : {}) });
  if (sys.dryRun) return { command, exitCode: 0, stdout: '', stderr: '', failed: false, timedOut: false };
  sys.log.debug(`$ ${command}`);
  return sys.runner.run(file, args, opts);
}

/** Igual que mutate, pero lanza si el comando falla. */
export async function mutateOk(sys: Sys, file: string, args: readonly string[], opts: ExecOptions = {}, detail?: string): Promise<ExecResult> {
  const r = await mutate(sys, file, args, opts, detail);
  if (r.exitCode !== 0) throw new CommandError(r);
  return r;
}

/** Ejecuta un comando de solo lectura: corre también en --dry-run. */
export async function query(sys: Sys, file: string, args: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
  sys.log.debug(`$ ${describeCommand(file, args)}`);
  return sys.runner.run(file, args, opts);
}

export async function queryOk(sys: Sys, file: string, args: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const r = await query(sys, file, args, opts);
  if (r.exitCode !== 0) throw new CommandError(r);
  return r;
}

/** Carpeta del paquete: los binarios empaquetados viven en <paquete>/bin (o dist/ en el repo). */
export function defaultPackageDir(): string {
  if (process.env.HANGAR_PACKAGE_DIR) return process.env.HANGAR_PACKAGE_DIR;
  const script = process.argv[1] ? path.resolve(process.argv[1]) : fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(script), '..');
}

/** IPv4 locales de /proc/net/fib_trie: las entradas "/32 host LOCAL", sin loopback. */
export function procIpv4(text: string): string[] {
  const out = new Set<string>();
  let last = '';
  for (const line of text.split('\n')) {
    const ip = /[|+]-- (\d+\.\d+\.\d+\.\d+)\s*$/.exec(line);
    if (ip) last = ip[1]!;
    else if (/\/32 host LOCAL/.test(line) && last && !last.startsWith('127.')) out.add(last);
  }
  return [...out];
}

/** IPv6 globales de /proc/net/if_inet6 (sin loopback ni link-local), en forma corta. */
export function procIpv6(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const [hex, , , scope, , name] = line.trim().split(/\s+/);
    if (!hex || hex.length !== 32 || scope !== '00' || name === 'lo') continue;
    const full = hex.match(/.{4}/g)!.join(':');
    out.push(new URL(`http://[${full}]/`).hostname.slice(1, -1));
  }
  return out;
}

export const realNet: Net = {
  fetch: (...args) => fetch(...args),
  async resolveHost(host: string) {
    const out: string[] = [];
    for (const fn of [resolve4, resolve6]) {
      try {
        out.push(...(await fn(host)));
      } catch {
        // sin registros de ese tipo
      }
    }
    return out;
  },
  localAddresses() {
    try {
      return Object.values(networkInterfaces())
        .flat()
        .filter((i): i is NonNullable<typeof i> => Boolean(i) && !i!.internal)
        .map((i) => i.address);
    } catch {
      // Sin netlink (el servicio del panel limita las familias de sockets): se leen de /proc.
      const read = (f: string) => {
        try {
          return readFileSync(f, 'utf8');
        } catch {
          return '';
        }
      };
      return [...procIpv4(read('/proc/net/fib_trie')), ...procIpv6(read('/proc/net/if_inet6'))];
    }
  },
  async sendMail(msg) {
    const { createTransport } = await import('nodemailer');
    const transport = createTransport({
      host: msg.host,
      port: msg.port,
      secure: msg.secure,
      ...(msg.user ? { auth: { user: msg.user, pass: msg.password ?? '' } } : {}),
      connectionTimeout: 20_000,
    });
    await transport.sendMail({ from: msg.from, to: msg.to, subject: msg.subject, text: msg.text });
  },
};

export interface SysOptions {
  root?: string;
  runner?: Runner;
  dryRun?: boolean;
  log?: Logger;
  origin?: Origin;
  actor?: string;
  ip?: string;
  packageDir?: string;
  net?: Net;
  now?: () => Date;
  isRoot?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

export function createSys(opts: SysOptions = {}): Sys {
  return {
    paths: createPaths(opts.root ?? '/'),
    runner: opts.runner ?? new RealRunner(),
    dryRun: opts.dryRun ?? false,
    log: opts.log ?? silentLogger,
    changes: [],
    now: opts.now ?? (() => new Date()),
    isRoot: opts.isRoot ?? isRootProcess(),
    packageDir: opts.packageDir ?? defaultPackageDir(),
    origin: opts.origin ?? 'cli',
    actor: opts.actor ?? process.env.HANGAR_ACTOR ?? process.env.SUDO_USER ?? process.env.USER ?? process.env.LOGNAME ?? 'desconocido',
    ...(opts.ip ? { ip: opts.ip } : {}),
    net: opts.net ?? realNet,
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
}

/** Copia del contexto con otro modo de dry-run u otro logger. */
export function withSys(sys: Sys, patch: Partial<Sys>): Sys {
  return { ...sys, ...patch };
}
