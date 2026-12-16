/**
 * deploy, promote, migrate y rollback corren como `apps` (especificación 11): si se llaman
 * como root, hangar se vuelve a ejecutar con runuser, así los archivos de las releases
 * quedan de `apps` y PM2 es el del usuario apps.
 */
import { execa } from 'execa';
import { isRootProcess } from './exec';

export function shouldReexecAsApps(): boolean {
  return isRootProcess() && !process.env.HANGAR_ROOT;
}

/** Vuelve a ejecutar el mismo comando como apps y devuelve su código de salida. */
export async function reexecAsApps(): Promise<number> {
  // Desde el panel, HANGAR_ACTOR ya trae el usuario del panel (lo valida la CLI): se conserva.
  const fromPanel = process.env.SUDO_USER === 'panel';
  const actor = fromPanel ? (process.env.HANGAR_ACTOR ?? '') : (process.env.SUDO_USER ?? process.env.USER ?? 'root');
  const r = await execa('runuser', ['-u', 'apps', '--', process.execPath, ...process.execArgv, process.argv[1]!, ...process.argv.slice(2)], {
    stdio: 'inherit',
    reject: false,
    env: { HANGAR_ACTOR: actor, HANGAR_ORIGIN: process.env.HANGAR_ORIGIN ?? 'cli', HOME: '/home/apps' },
    extendEnv: true,
  });
  return r.exitCode ?? 1;
}
