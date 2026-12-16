// Abre el panel en modo demo (datos de ejemplo, sin servidor): http://127.0.0.1:3900
// Requiere `npm run build` (con npm ci --prefix packages/panel-web antes, para la web).
// La base de la demo queda en dev/.panel-demo/ (ignorada por git). No toca el sistema.
import { spawn } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = path.join(root, 'dist', 'panel', 'api.js');
const web = path.join(root, 'dist', 'panel', 'web');
if (!(await stat(api).catch(() => null))) {
  console.error('Falta dist/panel/api.js: corre npm run build.');
  process.exit(1);
}
const dir = path.join(root, 'dev', '.panel-demo');
await mkdir(dir, { recursive: true });
const child = spawn(process.execPath, [api], {
  stdio: 'inherit',
  env: {
    ...process.env,
    HANGAR_PANEL_DEMO: '1',
    HANGAR_PANEL_LISTEN: '127.0.0.1:3900',
    HANGAR_PANEL_DB: path.join(dir, 'panel.db'),
    ...((await stat(path.join(web, 'index.html')).catch(() => null)) ? { HANGAR_PANEL_WEB: web } : {}),
  },
});
child.on('exit', (code) => process.exit(code ?? 0));
