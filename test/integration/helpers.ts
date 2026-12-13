/**
 * Utilidades de las pruebas de integración: ejecutan comandos dentro de la VM de Multipass.
 * Todas las pruebas se saltan si Multipass no está instalado.
 */
import { execa, execaSync } from 'execa';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MOUNT = '/home/ubuntu/hangar';

export const hasMultipass = (() => {
  try {
    execaSync('multipass', ['version']);
    return true;
  } catch {
    return false;
  }
})();

export interface Res {
  code: number;
  out: string;
  err: string;
}

export class Vm {
  constructor(readonly name: string) {}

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
  async exec(args: string[], opts: { input?: string; sudo?: boolean } = {}): Promise<Res> {
    const argv = ['exec', this.name, '--working-directory', MOUNT, '--', ...(opts.sudo ? ['sudo'] : []), ...args];
    const r = await execa('multipass', argv, { reject: false, ...(opts.input !== undefined ? { input: opts.input } : {}) });
    return { code: r.exitCode ?? 1, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  }

  /** Ejecuta un script Bash fijo como root (sin datos externos interpolados). */
  async sh(script: string): Promise<Res> {
    return this.exec(['bash', '-c', script], { sudo: true });
  }

  async hangar(...args: string[]): Promise<Res> {
    return this.exec(['hangar', ...args], { sudo: true });
  }

  async ip(): Promise<string> {
    const r = await execa('multipass', ['info', this.name, '--format', 'json']);
    const info = JSON.parse(r.stdout).info[this.name];
    return info.ipv4[0];
  }

  async destroy(): Promise<void> {
    await this.npmVm('destroy');
  }

  /** VM nueva con el repo montado. */
  async fresh(): Promise<void> {
    await this.destroy();
    const up = await this.npmVm('up');
    if (up.code !== 0) throw new Error(`no se pudo crear la VM ${this.name}:\n${up.out}\n${up.err}`);
  }

  async install(...args: string[]): Promise<Res> {
    return this.npmVm('install', ...args);
  }
}
