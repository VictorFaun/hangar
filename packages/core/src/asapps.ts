/**
 * deploy, promote, migrate y rollback corren como `apps` (especificación 11): si se llaman
 * como root, hangar se vuelve a ejecutar con runuser, así los archivos de las releases
 * quedan de `apps` y PM2 es el del usuario apps.
 */
import { APPS_USER, PANEL_SYSTEM_USER, SERVER_PATHS } from './naming';
import { execa } from 'execa';
import { isRootProcess, RUNUSER } from './exec';

export function shouldReexecAsApps(): boolean {
  return isRootProcess() && !process.env.HANGAR_ROOT;
}

/** Vuelve a ejecutar el mismo comando como apps y devuelve su código de salida. */
export async function reexecAsApps(): Promise<number> {
  // Desde el panel, HANGAR_ACTOR ya trae el usuario del panel (lo valida la CLI): se conserva.
  const fromPanel = process.env.SUDO_USER === PANEL_SYSTEM_USER;
  const actor = fromPanel ? (process.env.HANGAR_ACTOR ?? '') : (process.env.SUDO_USER ?? process.env.USER ?? 'root');
  // Desde el home de apps: el directorio actual de quien corre sudo hangar suele no ser accesible
  // para apps, y los comandos que lanzara sin cwd no arrancarían (D-092). Estos comandos no
  // reciben rutas relativas.
  const r = await execa(RUNUSER, ['-u', APPS_USER, '--', process.execPath, ...process.execArgv, process.argv[1]!, ...process.argv.slice(2)], {
    cwd: SERVER_PATHS.appsHome,
    stdio: 'inherit',
    reject: false,
    env: { HANGAR_ACTOR: actor, HANGAR_ORIGIN: process.env.HANGAR_ORIGIN ?? 'cli', HOME: SERVER_PATHS.appsHome },
    extendEnv: true,
  });
  return r.exitCode ?? 1;
}
