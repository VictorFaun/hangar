/**
 * Cómo habla panel-api con hangar (plan 2.1, capa 5): panel-api corre como el usuario `panel`
 * y solo puede ejecutar `sudo -n /opt/hangar/current/bin/hangar <subcomando fijo> …`. Cada
 * argumento se valida aquí antes de llamar; nunca hay texto libre ni shell.
 */
import { execa } from 'execa';
import { HangarError, InvalidInputError } from '../errors';
import { RE, type Ref } from '../naming';
import type { AuditEntry } from '../audit';
import type { BackupList, DeployHistory, SystemInfo } from '../insights';
import type { StatusRow } from '../ops';
import type { ReleaseRow } from '../deploy/release';

/** Quién hace la petición, para la auditoría de hangar. */
export interface PanelActor {
  username: string;
  ip: string;
}

/** Error de hangar con su código de salida (especificación 11). */
export class HangarCallError extends HangarError {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }

  /** Código HTTP equivalente al código de salida. */
  get httpStatus(): number {
    return ({ 2: 400, 3: 404, 4: 403, 5: 409 } as Record<number, number>)[this.code] ?? 500;
  }
}

export interface LogStream {
  stop(): void;
  done: Promise<void>;
}

/** Ejecuta hangar. La implementación real usa sudo; las pruebas y el modo demo, otra. */
export interface HangarRunner {
  json<T>(args: string[], actor: PanelActor): Promise<T>;
  stream(args: string[], actor: PanelActor, onLine: (line: string) => void): LogStream;
}

export class SudoHangarRunner implements HangarRunner {
  constructor(private readonly bin = '/opt/hangar/current/bin/hangar') {}

  private env(actor: PanelActor): Record<string, string> {
    // sudo deja pasar solo estas variables (env_keep de la regla del panel).
    return { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', HANGAR_ACTOR: actor.username, HANGAR_ACTOR_IP: actor.ip };
  }

  async json<T>(args: string[], actor: PanelActor): Promise<T> {
    const r = await execa('sudo', ['-n', this.bin, ...args, '--json'], { env: this.env(actor), extendEnv: false, reject: false, timeout: 600_000, stdin: 'ignore' });
    if (r.exitCode !== 0) {
      const msg = String(r.stderr).split('\n').filter((l) => l.startsWith('error')).pop()?.replace(/^error( inesperado)?: /, '') ?? 'hangar falló';
      throw new HangarCallError(msg, r.exitCode ?? 1);
    }
    try {
      return JSON.parse(String(r.stdout)) as T;
    } catch {
      throw new HangarCallError('hangar no devolvió JSON', 1);
    }
  }

  stream(args: string[], actor: PanelActor, onLine: (line: string) => void): LogStream {
    const child = execa('sudo', ['-n', this.bin, ...args], { env: this.env(actor), extendEnv: false, reject: false, stdin: 'ignore', lines: false, buffer: false });
    let rest = '';
    child.stdout?.on('data', (d: Buffer) => {
      const text = rest + d.toString('utf8');
      const lines = text.split('\n');
      rest = lines.pop() ?? '';
      for (const l of lines) onLine(l);
    });
    return {
      stop: () => {
        child.kill('SIGTERM');
      },
      done: child.then(
        () => undefined,
        () => undefined,
      ),
    };
  }
}

// ---------------------------------------------------------------------------- validación

function name(s: string, what: string): string {
  if (!RE.name.test(s)) throw new InvalidInputError(`${what} inválido: "${s}"`);
  return s;
}

/** Arma `<app>[/<componente>]@<entorno>` validando cada parte. */
export function panelRef(app: string, env?: string, component?: string): string {
  name(app, 'app');
  if (component !== undefined && !RE.component.test(component)) throw new InvalidInputError(`componente inválido: "${component}"`);
  if (env !== undefined) name(env, 'entorno');
  return `${app}${component ? `/${component}` : ''}${env ? `@${env}` : ''}`;
}

/** Entorno, con su componente si es de un proyecto. */
export interface EnvRef {
  app: string;
  env: string;
  component?: string;
}

export interface MigrateStatusRow {
  release: string;
  active: boolean;
  tool: string;
  unknown?: boolean;
  output?: string;
  applied: { name: string; applied_at?: string }[];
  pending: string[];
}

export interface AuditFilter {
  app?: string;
  user?: string;
  command?: string;
  origin?: string;
  limit?: number;
}

const COMMAND = /^[a-z][a-z -]{0,40}$/;
const AUDIT_USER = /^[a-z_][a-z0-9_.:-]{0,63}$/;

/** Las llamadas que puede hacer el panel. Cada una es un subcomando fijo de hangar. */
export class PanelHangar {
  constructor(private readonly runner: HangarRunner) {}

  system(a: PanelActor): Promise<SystemInfo> {
    return this.runner.json(['system'], a);
  }

  status(a: PanelActor, app?: string): Promise<StatusRow[]> {
    return this.runner.json(['status', ...(app ? [name(app, 'app')] : [])], a);
  }

  show(a: PanelActor, app: string, env: string, component?: string): Promise<Record<string, unknown>> {
    return this.runner.json(['show', panelRef(app, env, component)], a);
  }

  releases(a: PanelActor, app: string, env: string, component?: string): Promise<ReleaseRow[]> {
    return this.runner.json(['releases', panelRef(app, env, component)], a);
  }

  deploys(a: PanelActor, app: string, env: string, component?: string): Promise<DeployHistory> {
    return this.runner.json(['deploys', panelRef(app, env, component)], a);
  }

  backups(a: PanelActor, app?: string): Promise<BackupList> {
    return this.runner.json(['backup', 'list', ...(app ? [name(app, 'app')] : [])], a);
  }

  audit(a: PanelActor, f: AuditFilter): Promise<AuditEntry[]> {
    const args = ['audit', '--limit', String(Math.min(Math.max(Math.trunc(f.limit ?? 200), 1), 2000))];
    if (f.app) args.push('--app', name(f.app, 'app'));
    if (f.user) {
      if (!AUDIT_USER.test(f.user)) throw new InvalidInputError(`usuario inválido: "${f.user}"`);
      args.push('--user', f.user);
    }
    if (f.command) {
      if (!COMMAND.test(f.command)) throw new InvalidInputError(`comando inválido: "${f.command}"`);
      args.push('--command', f.command);
    }
    if (f.origin) {
      if (!['cli', 'ci', 'panel', 'cron'].includes(f.origin)) throw new InvalidInputError(`origen inválido: "${f.origin}"`);
      args.push('--origin', f.origin);
    }
    return this.runner.json(args, a);
  }

  /** Migraciones aplicadas y pendientes de la release activa. */
  migrateStatus(a: PanelActor, app: string, env: string, component?: string): Promise<MigrateStatusRow> {
    return this.runner.json(['migrate', panelRef(app, env, component), '--status'], a);
  }

  // -------------------------------------------------------------------------- nivel 2 (operador)

  /** Vuelve a la release anterior o a la indicada (que ya está en el servidor). */
  rollback(a: PanelActor, ref: EnvRef, release?: string): Promise<unknown> {
    if (release !== undefined && !RE.release.test(release)) throw new InvalidInputError(`release inválida: "${release}"`);
    return this.runner.json(['rollback', panelRef(ref.app, ref.env, ref.component), ...(release ? [release] : [])], a);
  }

  restart(a: PanelActor, ref: EnvRef): Promise<unknown> {
    return this.runner.json(['restart', panelRef(ref.app, ref.env, ref.component)], a);
  }

  pause(a: PanelActor, ref: EnvRef): Promise<unknown> {
    return this.runner.json(['pause', panelRef(ref.app, ref.env, ref.component)], a);
  }

  resume(a: PanelActor, ref: EnvRef): Promise<unknown> {
    return this.runner.json(['resume', panelRef(ref.app, ref.env, ref.component)], a);
  }

  /** Activa en `to` la release que corre en `from` (todos los componentes si es un proyecto). */
  promote(a: PanelActor, app: string, from: string, to: string, component?: string): Promise<unknown> {
    if (from === to) throw new InvalidInputError('el origen y el destino son el mismo entorno');
    name(from, 'entorno');
    name(to, 'entorno');
    return this.runner.json(['promote', panelRef(app, undefined, component), '--from', from, '--to', to, '--yes'], a);
  }

  /** Aplica las migraciones pendientes (con snapshot previo, lo hace hangar). */
  migrate(a: PanelActor, ref: EnvRef): Promise<unknown> {
    return this.runner.json(['migrate', panelRef(ref.app, ref.env, ref.component)], a);
  }

  /** Reinicia la base con datos de ejemplo. hangar lo rechaza en entornos protegidos. */
  dbReset(a: PanelActor, ref: EnvRef): Promise<unknown> {
    return this.runner.json(['db', 'reset', panelRef(ref.app, ref.env, ref.component), '--yes'], a);
  }

  /** Backup inmediato de la base del entorno (queda en snapshots/). */
  dbBackup(a: PanelActor, ref: EnvRef): Promise<{ file: string }> {
    return this.runner.json(['db', 'backup', panelRef(ref.app, ref.env, ref.component)], a);
  }

  /** Logs en vivo: las últimas `lines` líneas y lo que llegue después. */
  logs(a: PanelActor, ref: Ref & { env: string }, lines: number, onLine: (line: string) => void, filter?: 'app' | 'nginx'): LogStream {
    const n = Math.min(Math.max(Math.trunc(lines), 1), 2000);
    const r = panelRef(ref.app, ref.env, ref.component);
    return this.runner.stream(['logs', r, '--lines', String(n), '--follow', ...(filter ? [`--${filter}`] : [])], a, onLine);
  }
}
