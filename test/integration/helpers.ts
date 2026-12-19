/**
 * Utilidades de las pruebas de integración: ejecutan comandos en el servidor de prueba, que es
 * una VM de Multipass o, con HANGAR_TEST_HOST=<ip>, un VPS desechable por SSH (dev/vm.mjs).
 * Todas las pruebas se saltan si no hay ninguno de los dos.
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execa, execaSync } from 'execa';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MOUNT = '/home/ubuntu/hangar';

/** Llave privada de deploy que `npm run vm -- install` guardó para esa VM. */
export const keyFile = (vmName: string, scope: 'standard' | 'protected'): string =>
  path.join(ROOT, 'dev', 'keys', vmName, `deploy-${scope}`);

/** Modo VPS: IP del servidor principal y del segundo (M8). */
export const VPS_HOST = process.env.HANGAR_TEST_HOST;
export const VPS_HOST2 = process.env.HANGAR_TEST_HOST2;
const VM2_NAME = process.env.HANGAR_VM2_NAME ?? 'hangar-m8b';

const hasMultipass = (() => {
  try {
    execaSync('multipass', ['version']);
    return true;
  } catch {
    return false;
  }
})();

/** Hay un servidor de prueba (Multipass o VPS). */
export const hasTarget = Boolean(VPS_HOST) || hasMultipass;

/** Hay un segundo servidor para la recuperación de M8. */
export const hasSecondTarget = VPS_HOST ? Boolean(VPS_HOST2) : hasMultipass;

/** Comillas simples de shell para el lado remoto (ssh une los argumentos en una sola línea). */
const shq = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

function sshArgs(host: string): string[] {
  const key = process.env.HANGAR_TEST_KEY;
  return [
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'LogLevel=ERROR',
    '-o', 'ConnectTimeout=15',
    ...(key ? ['-i', key, '-o', 'IdentitiesOnly=yes'] : []),
    `ubuntu@${host}`,
  ];
}

export interface Res {
  code: number;
  out: string;
  err: string;
}

/** Límite de un comando en la VM: menor que el de las pruebas (15 min) para que el fallo diga qué se colgó. */
const EXEC_TIMEOUT_MS = 8 * 60 * 1000;

export class Vm {
  /** IP del VPS en modo SSH; undefined con Multipass. */
  readonly host: string | undefined;

  constructor(readonly name: string) {
    this.host = VPS_HOST ? (name === VM2_NAME ? VPS_HOST2 : VPS_HOST) : undefined;
  }

  async npmVm(...args: string[]): Promise<Res> {
    const r = await execa(process.execPath, [path.join(ROOT, 'dev', 'vm.mjs'), ...args], {
      cwd: ROOT,
      env: { HANGAR_VM_NAME: this.name },
      reject: false,
      all: true,
    });
    return { code: r.exitCode ?? 1, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  }

  /** Ejecuta un comando en la VM (lista de argumentos). */
  async exec(args: string[], opts: { input?: string | Buffer; sudo?: boolean; timeoutMs?: number } = {}): Promise<Res> {
    const full = [...(opts.sudo ? ['sudo'] : []), ...args];
    const line = full.map(shq).join(' ');
    // En Windows, multipass exec no vuelve (hasta el límite) en algunos casos.
    const timeout = opts.timeoutMs ?? EXEC_TIMEOUT_MS;
    const hung = (file: string, out: string, err: string): Res => ({
      code: 124,
      out,
      err: `sin respuesta de ${file} tras ${timeout / 1000} s: ${full.join(' ').slice(0, 200)}\n${err}`,
    });

    if (this.host) {
      const r = await execa('ssh', [...sshArgs(this.host), `cd ${shq(MOUNT)} 2>/dev/null || cd ~; ${line}`], {
        reject: false,
        timeout,
        ...(opts.input !== undefined ? { input: opts.input } : { stdin: 'ignore' as const }),
      });
      if (r.timedOut) return hung('ssh', String(r.stdout ?? ''), String(r.stderr ?? ''));
      return { code: r.exitCode ?? 1, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
    }

    // Multipass en Windows: pierde las comillas, no cierra la entrada estándar y se queda detenido
    // cuando un comando escribe más de 4 KB. La línea viaja en base64 (dev/vm-run.sh), y la entrada
    // y la salida van por archivos de la carpeta montada (dev/.vm/ está en .gitignore), que se
    // borran al terminar.
    const id = randomBytes(8).toString('hex');
    const local = (ext: string) => path.join(ROOT, 'dev', '.vm', 'io', `${id}.${ext}`);
    const remote = (ext: string) => shq(`${MOUNT}/dev/.vm/io/${id}.${ext}`);
    await mkdir(path.dirname(local('in')), { recursive: true });
    let wrapped = line;
    if (opts.input !== undefined) {
      await writeFile(local('in'), opts.input, { mode: 0o600 });
      wrapped += ` < ${remote('in')}`;
    }
    wrapped = `{ ${wrapped}; } > ${remote('out')} 2> ${remote('err')}`;
    try {
      const r = await execa('multipass', ['exec', this.name, '--working-directory', MOUNT, '--', 'bash', `${MOUNT}/dev/vm-run.sh`, Buffer.from(wrapped).toString('base64')], {
        reject: false,
        timeout,
        stdin: 'ignore',
      });
      const out = await readFile(local('out'), 'utf8').catch(() => '');
      const err = (await readFile(local('err'), 'utf8').catch(() => '')) + String(r.stderr ?? '');
      if (r.timedOut) return hung('multipass', out, err);
      return { code: r.exitCode ?? 1, out, err };
    } finally {
      await Promise.all(['in', 'out', 'err'].map((e) => rm(local(e), { force: true })));
    }
  }

  /** Ejecuta un script Bash fijo como root (sin datos externos interpolados). */
  async sh(script: string): Promise<Res> {
    return this.exec(['bash', '-c', script], { sudo: true });
  }

  async hangar(...args: string[]): Promise<Res> {
    // Desde la carpeta del repo, a la que hangar-apps no puede entrar: igual que sudo hangar desde el
    // home del administrador (D-092).
    return this.exec(['hangar', ...args], { sudo: true });
  }

  async ip(): Promise<string> {
    if (this.host) return this.host;
    const r = await execa('multipass', ['info', this.name, '--format', 'json']);
    const info = JSON.parse(r.stdout).info[this.name];
    return info.ipv4[0];
  }

  async destroy(): Promise<void> {
    await this.npmVm('destroy');
  }

  /** Servidor limpio con el repo (VM nueva; en un VPS exige que esté recién reinstalado). */
  async fresh(): Promise<void> {
    const r = await this.npmVm('fresh');
    if (r.code !== 0) throw new Error(`no hay un servidor limpio para ${this.name}:\n${r.out}\n${r.err}`);
  }

  /** Vuelve a copiar el repo al VPS (con Multipass está montado y no hace nada). */
  async sync(): Promise<void> {
    if (!this.host) return;
    const r = await this.npmVm('sync');
    if (r.code !== 0) throw new Error(`no se pudo copiar el repo a ${this.host}:\n${r.out}\n${r.err}`);
  }

  async install(...args: string[]): Promise<Res> {
    return this.npmVm('install', ...args);
  }
}
