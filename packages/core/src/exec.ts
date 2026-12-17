/**
 * Ejecución de comandos del sistema. Siempre con lista de argumentos (execa, sin shell):
 * ningún dato de entrada se concatena en un string de shell.
 */
import { execa } from 'execa';

export interface ExecOptions {
  cwd?: string;
  /** Variables adicionales. Con `cleanEnv`, solo estas (más PATH). */
  env?: Record<string, string | undefined>;
  cleanEnv?: boolean;
  input?: string | Buffer;
  /** Usuario del sistema con el que se ejecuta. Si hangar corre como root usa `runuser`. */
  user?: string;
  timeoutMs?: number;
  /** Si es false (por defecto) un código distinto de 0 no lanza: se devuelve en el resultado. */
  reject?: boolean;
  /** `inherit` muestra la salida en vivo (por ejemplo en ci-gate o logs --follow). */
  stdio?: 'pipe' | 'inherit';
  /** Archivo donde se escribe stdout (por ejemplo un dump). */
  stdoutFile?: string;
  /** Archivo que se envía por stdin. */
  stdinFile?: string;
  /** Escribe stdout y stderr en vivo con este callback (además de capturarlos). */
  onOutput?: (chunk: string) => void;
}

export interface ExecResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  failed: boolean;
  timedOut: boolean;
}

export interface Runner {
  run(file: string, args: readonly string[], opts?: ExecOptions): Promise<ExecResult>;
}

export class CommandError extends Error {
  readonly result: ExecResult;
  constructor(result: ExecResult) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-5).join('\n');
    super(`falló ${result.command} (código ${result.exitCode})${detail ? `:\n${detail}` : ''}`);
    this.name = 'CommandError';
    this.result = result;
  }
}

export function describeCommand(file: string, args: readonly string[]): string {
  return [file, ...args].map((a) => (/^[A-Za-z0-9_./:=@%+,-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`)).join(' ');
}

function currentUser(): string {
  return process.env.USER ?? process.env.LOGNAME ?? process.env.USERNAME ?? '';
}

export function isRootProcess(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

/** runuser de util-linux (Ubuntu: /usr/sbin; /sbin es un enlace). */
export const RUNUSER = '/usr/sbin/runuser';

/** Ejecutor real basado en execa. */
export class RealRunner implements Runner {
  async run(file: string, args: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
    let cmd = file;
    let argv = [...args];
    if (opts.user && opts.user !== currentUser()) {
      if (!isRootProcess()) throw new Error(`no se puede ejecutar como ${opts.user}: hangar no corre como root`);
      argv = ['-u', opts.user, '--', file, ...args];
      // Con ruta completa: muchos comandos reciben un PATH propio sin /usr/sbin.
      cmd = RUNUSER;
    }
    const env: Record<string, string> = {};
    if (opts.cleanEnv) env.PATH = process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    for (const [k, v] of Object.entries(opts.env ?? {})) if (v !== undefined) env[k] = v;

    // Como otro usuario y sin cwd, se parte de /: el directorio actual (el home de quien corre
    // sudo hangar) puede no ser accesible para ese usuario, y el comando no arrancaría (D-092).
    const cwd = opts.cwd ?? (cmd === RUNUSER ? '/' : undefined);
    const child = execa(cmd, argv, {
      ...(cwd ? { cwd } : {}),
      env,
      extendEnv: !opts.cleanEnv,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.stdinFile ? { inputFile: opts.stdinFile } : {}),
      ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
      reject: false,
      stripFinalNewline: true,
      ...(opts.stdio === 'inherit' ? { stdout: 'inherit', stderr: 'inherit' } : {}),
      ...(opts.stdoutFile ? { stdout: { file: opts.stdoutFile } } : {}),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (opts.onOutput && opts.stdio !== 'inherit') {
      child.stdout?.on('data', (d: Buffer) => opts.onOutput!(d.toString()));
      child.stderr?.on('data', (d: Buffer) => opts.onOutput!(d.toString()));
    }
    const r = await child;
    const result: ExecResult = {
      command: describeCommand(file, args),
      exitCode: typeof r.exitCode === 'number' ? r.exitCode : r.timedOut ? 124 : 1,
      stdout: typeof r.stdout === 'string' ? r.stdout : '',
      stderr: typeof r.stderr === 'string' ? r.stderr : '',
      failed: Boolean(r.failed),
      timedOut: Boolean(r.timedOut),
    };
    if (r.failed && result.exitCode === 0) result.exitCode = 1;
    // Si el comando ni siquiera arrancó (no existe, cwd inaccesible…), el motivo no está en stderr.
    if (typeof r.exitCode !== 'number' && !r.timedOut && !result.stderr) {
      result.stderr = `no se pudo ejecutar ${result.command}: ${'shortMessage' in r ? String(r.shortMessage) : 'error desconocido'}`;
    }
    if (opts.reject && result.exitCode !== 0) throw new CommandError(result);
    return result;
  }
}

export interface FakeCall {
  file: string;
  args: string[];
  opts: ExecOptions;
}

export type FakeHandler = (call: FakeCall) => Partial<ExecResult> | undefined | Promise<Partial<ExecResult> | undefined>;

/** Ejecutor falso para pruebas: registra las llamadas y responde según handlers. */
export class FakeRunner implements Runner {
  readonly calls: FakeCall[] = [];
  private handlers: { match: (c: FakeCall) => boolean; handler: FakeHandler }[] = [];

  /** Registra una respuesta para los comandos cuyo texto empieza con `prefix` (o que cumplen la función). */
  on(prefix: string | ((c: FakeCall) => boolean), handler: FakeHandler | Partial<ExecResult>): this {
    const match = typeof prefix === 'string' ? (c: FakeCall) => [c.file, ...c.args].join(' ').startsWith(prefix) : prefix;
    this.handlers.unshift({ match, handler: typeof handler === 'function' ? handler : () => handler });
    return this;
  }

  async run(file: string, args: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const call: FakeCall = { file, args: [...args], opts };
    this.calls.push(call);
    let partial: Partial<ExecResult> | undefined;
    for (const h of this.handlers) {
      if (h.match(call)) {
        partial = await h.handler(call);
        if (partial !== undefined) break;
      }
    }
    const result: ExecResult = {
      command: describeCommand(file, args),
      exitCode: 0,
      stdout: '',
      stderr: '',
      failed: false,
      timedOut: false,
      ...partial,
    };
    result.failed = result.exitCode !== 0;
    if (opts.reject && result.exitCode !== 0) throw new CommandError(result);
    return result;
  }

  /** Comandos ejecutados, como texto. */
  commands(): string[] {
    return this.calls.map((c) => [c.opts.user ? `[${c.opts.user}]` : '', c.file, ...c.args].filter(Boolean).join(' '));
  }
}
