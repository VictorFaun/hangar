/**
 * Cómo habla panel-api con hangar (plan 2.1, capa 5): panel-api corre como el usuario `panel`
 * y solo puede ejecutar `sudo -n /opt/hangar/current/bin/hangar <subcomando fijo> …`. Cada
 * argumento se valida aquí antes de llamar; nunca hay texto libre ni shell.
 */
import { execa } from 'execa';
import { HangarError, InvalidInputError } from '../errors';
import { assertRelease, RE, type Ref } from '../naming';
import { assertBackupFile } from '../delete';
import type { AuditEntry } from '../audit';
import type { BackupList, DeployHistory, SystemInfo } from '../insights';
import type { StatusRow } from '../ops';
import type { ReleaseRow } from '../deploy/release';
import { assertServerSecret, cleanSecretValue, type SecretInfo } from '../secrets';
import { assertMeasure, assertValue, type SecurityChange, type SecurityStatus } from '../security';
import type { AppKeys, CiSetup } from '../ci';
import type { CiConfigInput, CiConfigResult } from '../ciconfig';
import type { ServerReport } from '../report';
import type { VersionInfo } from '../selfupdate';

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
  /** `input` va por la entrada estándar: secretos y registros nunca van en los argumentos. */
  json<T>(args: string[], actor: PanelActor, input?: string): Promise<T>;
  stream(args: string[], actor: PanelActor, onLine: (line: string) => void): LogStream;
}

export class SudoHangarRunner implements HangarRunner {
  constructor(private readonly bin = '/opt/hangar/current/bin/hangar') {}

  private env(actor: PanelActor): Record<string, string> {
    // sudo deja pasar solo estas variables (env_keep de la regla del panel).
    return { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', HANGAR_ACTOR: actor.username, HANGAR_ACTOR_IP: actor.ip };
  }

  async json<T>(args: string[], actor: PanelActor, input?: string): Promise<T> {
    const r = await execa('sudo', ['-n', this.bin, ...args, '--json'], { env: this.env(actor), extendEnv: false, reject: false, timeout: 600_000, ...(input !== undefined ? { input } : { stdin: 'ignore' as const }) });
    if (r.exitCode !== 0) {
      // sudo responde antes de llegar a hangar: la regla del panel no trae este comando (D-127).
      if (/^sudo: .*(password is required|not allowed)/m.test(String(r.stderr))) throw new HangarCallError('el panel no tiene permiso para este comando: corre en el servidor sudo hangar module enable panel', 4);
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

/** Formulario del asistente de nueva app (plan 2.2). */
export interface NewAppInput {
  name: string;
  type: 'api' | 'static' | 'project';
  /** En un proyecto, el repo de la API. */
  repo: string;
  /** Solo proyectos. */
  webRepo?: string;
  routing?: 'subdomains' | 'same-domain';
  /** `domain`: el de la app o, en un proyecto, el de la web. `apiDomain`: solo proyectos con subdomains. */
  environments: { name: string; domain: string; apiDomain?: string; branch?: string; database?: string }[];
  migrations?: 'none' | 'sql' | 'command';
  migrationsCommand?: string;
}

export interface EnvAddInput {
  from?: string;
  /** Dominio (app sola) o `<componente>=<dominio>` (proyecto). */
  domains?: string[];
  branch?: string;
  copyData?: boolean;
}

/** Comando de migraciones propio: texto simple, sin saltos de línea ni caracteres de shell. */
const MIGRATIONS_COMMAND = /^(?!-)[A-Za-z0-9 ._:/=@+-]{1,200}$/;
const BACKUP_NAME = /^[A-Za-z0-9._-]+\.sql\.gz$/;

/** Validaciones que panel-api hace antes de pedir el código TOTP. */
export function assertEnvKey(key: string): void {
  if (!RE.envKey.test(key)) throw new InvalidInputError(`nombre de variable inválido: "${key}"`);
}

export function assertBackupName(file: string): void {
  if (!BACKUP_NAME.test(file)) throw new InvalidInputError(`nombre de respaldo inválido: "${file}"`);
}

/** Tope del registro que manda el panel (un registro real pesa unos pocos KB). */
const MAX_REGISTRY = 64 * 1024;

function domain(s: string): string {
  if (!RE.hostname.test(s)) throw new InvalidInputError(`dominio inválido: "${s}"`);
  return s;
}

/** En un entorno protegido, el nombre de la app; en los demás basta --yes. */
function confirmArgs(confirmApp: string | undefined): string[] {
  return confirmApp !== undefined ? ['--confirm', name(confirmApp, 'app')] : ['--yes'];
}

/** Valida el formulario del asistente y arma los argumentos de `hangar new` (sin el modo). */
export function newAppArgs(i: NewAppInput): string[] {
  name(i.name, 'app');
  if (i.type !== 'api' && i.type !== 'static' && i.type !== 'project') throw new InvalidInputError('tipo inválido: usa api, static o project');
  if (!RE.repo.test(i.repo)) throw new InvalidInputError(`repo inválido: "${i.repo}" (usa owner/repo)`);
  if (i.environments.length === 0 || i.environments.length > 10) throw new InvalidInputError('indica entre 1 y 10 entornos');
  const project = i.type === 'project';
  if (!project && (i.webRepo !== undefined || i.routing !== undefined || i.environments.some((e) => e.apiDomain !== undefined))) {
    throw new InvalidInputError('repo de la web, routing y dominio de la API son solo para proyectos');
  }
  const args = ['new', i.name, '--type', i.type, '--repo', i.repo];
  if (i.webRepo !== undefined) {
    if (!RE.repo.test(i.webRepo)) throw new InvalidInputError(`repo de la web inválido: "${i.webRepo}" (usa owner/repo)`);
    args.push('--web-repo', i.webRepo);
  }
  if (i.routing !== undefined) {
    if (i.routing !== 'subdomains' && i.routing !== 'same-domain') throw new InvalidInputError('routing inválido: usa subdomains o same-domain');
    args.push('--routing', i.routing);
  }
  for (const e of i.environments) {
    name(e.name, 'entorno');
    domain(e.domain);
    if (e.apiDomain !== undefined) {
      if (i.routing === 'same-domain') throw new InvalidInputError('con same-domain la API no tiene dominio propio');
      domain(e.apiDomain);
    }
    if (e.branch !== undefined && !RE.branch.test(e.branch)) throw new InvalidInputError(`rama inválida: "${e.branch}"`);
    args.push('--env', `${e.name}=${e.domain}${e.apiDomain ? `,${e.apiDomain}` : ''}${e.branch ? `:${e.branch}` : ''}`);
  }
  // Base elegida a mano (D-102): si la de por defecto ya existe, el asistente pide otra.
  for (const e of i.environments) {
    if (e.database === undefined) continue;
    if (i.type === 'static') throw new InvalidInputError('una web no tiene base de datos');
    if (!RE.database.test(e.database)) throw new InvalidInputError(`base inválida para ${e.name}: "${e.database}" (minúsculas, números y _; empieza con letra)`);
    args.push('--database', `${e.name}=${e.database}`);
  }
  if (i.type === 'api' || project) {
    const m = i.migrations ?? 'sql';
    if (!['none', 'sql', 'command'].includes(m)) throw new InvalidInputError('migraciones inválidas: usa none, sql o command');
    args.push('--migrations', m);
    if (m === 'command') {
      if (!i.migrationsCommand || !MIGRATIONS_COMMAND.test(i.migrationsCommand)) throw new InvalidInputError('comando de migraciones inválido');
      args.push('--migrations-command', i.migrationsCommand);
    }
  }
  return args;
}

function registry(text: string): string {
  if (typeof text !== 'string' || text.length === 0) throw new InvalidInputError('el registro está vacío');
  if (Buffer.byteLength(text) > MAX_REGISTRY) throw new InvalidInputError('el registro es demasiado grande');
  return text;
}

/** Solo versiones finales: las candidatas se instalan por la CLI (D-109). */
function panelVersion(version: string): string {
  if (typeof version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) throw new InvalidInputError(`versión inválida: "${version}" (el panel solo instala versiones finales, como 1.2.0)`);
  return version;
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

  /** Informe completo: doctor, apps, backups y errores recientes (D-111). */
  report(a: PanelActor): Promise<ServerReport> {
    return this.runner.json(['report'], a);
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

  // -------------------------------------------------------------------------- nivel 3 (admin)

  /** Borra un respaldo local (D-124). En un entorno protegido hay que repetir el nombre de la app. */
  backupDelete(a: PanelActor, ref: EnvRef, kind: string, file: string, confirmApp?: string): Promise<unknown> {
    assertBackupFile(kind, file);
    return this.runner.json(['backup', 'delete', panelRef(ref.app, ref.env, ref.component), kind, file, ...confirmArgs(confirmApp)], a);
  }

  /** Borra una release guardada (D-124). hangar rechaza la activa. */
  releaseDelete(a: PanelActor, ref: EnvRef, release: string, confirmApp?: string): Promise<unknown> {
    return this.runner.json(['release', 'delete', panelRef(ref.app, ref.env, ref.component), assertRelease(release), ...confirmArgs(confirmApp)], a);
  }

  /** Claves del .env con los valores ocultos (hangar nunca devuelve valores secretos). */
  varsList(a: PanelActor, ref: EnvRef): Promise<unknown> {
    return this.runner.json(['vars', 'list', panelRef(ref.app, ref.env, ref.component)], a);
  }

  /** Fija una variable. El valor va por la entrada estándar: no queda en ps ni en los logs de sudo. */
  varsSet(a: PanelActor, ref: EnvRef, key: string, value: string): Promise<unknown> {
    if (!RE.envKey.test(key)) throw new InvalidInputError(`nombre de variable inválido: "${key}"`);
    if (typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 4096) throw new InvalidInputError('el valor no puede tener saltos de línea ni pasar de 4096 caracteres');
    return this.runner.json(['vars', 'set', panelRef(ref.app, ref.env, ref.component), key, '--stdin'], a, value);
  }

  varsUnset(a: PanelActor, ref: EnvRef, key: string): Promise<unknown> {
    if (!RE.envKey.test(key)) throw new InvalidInputError(`nombre de variable inválido: "${key}"`);
    return this.runner.json(['vars', 'unset', panelRef(ref.app, ref.env, ref.component), key], a);
  }

  /** Changelog, migraciones y vhosts de una versión, sin aplicarla (D-109). Descarga el paquete. */
  updateCheck(a: PanelActor, version: string): Promise<unknown> {
    return this.runner.json(['self-update', panelVersion(version), '--check'], a);
  }

  /** Consulta ahora si hay una versión nueva y guarda el resultado (D-125). */
  updateSearch(a: PanelActor): Promise<VersionInfo> {
    return this.runner.json(['version', '--refresh'], a);
  }

  /** Lanza la actualización aparte (systemd-run) y vuelve enseguida: el panel se reinicia al final. */
  updateStart(a: PanelActor, version: string): Promise<unknown> {
    return this.runner.json(['self-update', panelVersion(version), '--background'], a);
  }

  /** Medidas de seguridad del servidor (D-112): qué hace cada una y si está activa. */
  security(a: PanelActor): Promise<SecurityStatus> {
    return this.runner.json(['security', 'list'], a);
  }

  /** Lo que haría activar o apagar una medida, sin cambiar nada. */
  securityCheck(a: PanelActor, measure: string, value: string): Promise<SecurityChange> {
    assertMeasure(measure);
    assertValue(value);
    return this.runner.json(['security', 'set', measure, value, '--check'], a);
  }

  securitySet(a: PanelActor, measure: string, value: string): Promise<SecurityChange> {
    assertMeasure(measure);
    assertValue(value);
    return this.runner.json(['security', 'set', measure, value, '--yes'], a);
  }

  /** Lo que hay que crear en GitHub para conectar el repo de una app (D-110). */
  ciSetup(a: PanelActor, app: string): Promise<CiSetup> {
    return this.runner.json(['ci', 'setup', name(app, 'app')], a);
  }

  /** Cómo compila GitHub la unidad y la rama de cada entorno (D-116): va en JSON por la entrada estándar; hangar lo valida. */
  ciConfig(a: PanelActor, app: string, component: string | undefined, input: CiConfigInput): Promise<CiConfigResult> {
    if (component !== undefined && !RE.component.test(component)) throw new InvalidInputError(`componente inválido: "${component}"`);
    const unit = component ? `${name(app, 'app')}/${component}` : name(app, 'app');
    return this.runner.json(['ci', 'config', unit, '--stdin'], a, JSON.stringify(input));
  }

  /** Llaves de deploy propias de la app: las privadas vuelven una sola vez (D-110). */
  ciKeys(a: PanelActor, app: string): Promise<AppKeys> {
    return this.runner.json(['ci', 'keys', name(app, 'app'), '--yes'], a);
  }

  secrets(a: PanelActor): Promise<SecretInfo[]> {
    return this.runner.json(['secret', 'list'], a) as Promise<SecretInfo[]>;
  }

  /** El valor va por la entrada estándar, nunca en los argumentos de sudo. */
  secretSet(a: PanelActor, name: string, value: string): Promise<unknown> {
    assertServerSecret(name);
    return this.runner.json(['secret', 'set', name, '--stdin'], a, cleanSecretValue(value));
  }

  secretUnset(a: PanelActor, name: string): Promise<unknown> {
    assertServerSecret(name);
    return this.runner.json(['secret', 'unset', name], a);
  }

  /** Restaura un backup o snapshot. En un entorno protegido hay que repetir el nombre de la app. */
  dbRestore(a: PanelActor, ref: EnvRef, snapshot: string, confirmApp?: string): Promise<unknown> {
    if (!BACKUP_NAME.test(snapshot)) throw new InvalidInputError(`nombre de respaldo inválido: "${snapshot}"`);
    const args = ['db', 'restore', panelRef(ref.app, ref.env, ref.component), '--snapshot', snapshot];
    args.push(...(confirmApp !== undefined ? ['--confirm', name(confirmApp, 'app')] : ['--yes']));
    return this.runner.json(args, a);
  }

  /** Copia datos entre entornos, siempre anonimizados con data.sanitize. */
  dbClone(a: PanelActor, app: string, from: string, to: string, component?: string, confirmApp?: string): Promise<unknown> {
    if (from === to) throw new InvalidInputError('el origen y el destino son el mismo entorno');
    const args = ['db', 'clone', panelRef(app, undefined, component), '--from', name(from, 'entorno'), '--to', name(to, 'entorno')];
    args.push(...(confirmApp !== undefined ? ['--confirm', name(confirmApp, 'app')] : ['--yes']));
    return this.runner.json(args, a);
  }

  /** Vista previa del asistente: registro, cambios de apply y estado del DNS. */
  previewNewApp(a: PanelActor, i: NewAppInput): Promise<unknown> {
    return this.runner.json([...newAppArgs(i), '--preview'], a);
  }

  /** Crea el registro y, con `applyNow`, aplica la app. */
  newApp(a: PanelActor, i: NewAppInput, applyNow: boolean): Promise<unknown> {
    return this.runner.json([...newAppArgs(i), ...(applyNow ? ['--apply'] : []), '--yes'], a);
  }

  registryText(a: PanelActor, app: string): Promise<{ app: string; text: string }> {
    return this.runner.json(['edit', name(app, 'app'), '--print'], a);
  }

  previewEdit(a: PanelActor, app: string, text: string): Promise<{ changes: unknown[]; domainsChanged: boolean }> {
    return this.runner.json(['edit', name(app, 'app'), '--stdin', '--preview'], a, registry(text));
  }

  /** Guarda el registro editado (hangar lo valida) y lo aplica. */
  saveEdit(a: PanelActor, app: string, text: string): Promise<unknown> {
    return this.runner.json(['edit', name(app, 'app'), '--stdin', '--yes'], a, registry(text));
  }

  /** Aplica una app o un entorno (crea carpetas, vhost, base y certificado). */
  apply(a: PanelActor, app: string, env?: string): Promise<unknown> {
    return this.runner.json(['apply', panelRef(app, env), '--yes'], a);
  }

  /** Agrega un entorno copiando la configuración de otro. Con `dryRun`, solo lo muestra. */
  envAdd(a: PanelActor, app: string, env: string, i: EnvAddInput, dryRun: boolean): Promise<unknown> {
    const args = ['env', 'add', name(app, 'app'), name(env, 'entorno')];
    if (i.from !== undefined) args.push('--from', name(i.from, 'entorno'));
    for (const d of i.domains ?? []) {
      const eq = d.indexOf('=');
      if (eq >= 0) {
        if (!RE.component.test(d.slice(0, eq))) throw new InvalidInputError(`componente inválido: "${d.slice(0, eq)}"`);
        domain(d.slice(eq + 1));
      } else domain(d);
      args.push('--domain', d);
    }
    if (i.branch !== undefined) {
      if (!RE.branch.test(i.branch)) throw new InvalidInputError(`rama inválida: "${i.branch}"`);
      args.push('--branch', i.branch);
    }
    if (i.copyData) args.push('--copy-data');
    if (dryRun) args.push('--dry-run');
    return this.runner.json(args, a);
  }

  /** Quita un entorno (hangar lo respalda antes). En uno protegido hay que repetir el nombre. */
  envRemove(a: PanelActor, app: string, env: string, confirmApp?: string): Promise<unknown> {
    const args = ['env', 'remove', panelRef(app, env)];
    if (confirmApp !== undefined) args.push('--confirm', name(confirmApp, 'app'));
    return this.runner.json([...args, '--yes'], a);
  }

  /** Quita la app con todos sus entornos, tras respaldar. */
  removeApp(a: PanelActor, app: string): Promise<unknown> {
    return this.runner.json(['remove', name(app, 'app'), '--confirm', app], a);
  }

  /** Logs en vivo: las últimas `lines` líneas y lo que llegue después. */
  logs(a: PanelActor, ref: Ref & { env: string }, lines: number, onLine: (line: string) => void, filter?: 'app' | 'nginx'): LogStream {
    const n = Math.min(Math.max(Math.trunc(lines), 1), 2000);
    const r = panelRef(ref.app, ref.env, ref.component);
    return this.runner.stream(['logs', r, '--lines', String(n), '--follow', ...(filter ? [`--${filter}`] : [])], a, onLine);
  }
}
