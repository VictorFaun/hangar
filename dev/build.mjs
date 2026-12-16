// Empaqueta hangar, ci-gate y panel-api en un archivo JS cada uno (dist/hangar.js, dist/ci-gate.js, dist/panel/api.js).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = process.env.HANGAR_BUILD_VERSION ?? pkg.version;

const entries = [
  { in: 'packages/cli/src/main.ts', out: 'hangar.js' },
  { in: 'packages/ci-gate/src/main.ts', out: 'ci-gate.js' },
  { in: 'packages/panel-api/src/main.ts', out: 'panel/api.js' },
];

await mkdir(path.join(root, 'dist'), { recursive: true });
for (const entry of entries) {
  await build({
    absWorkingDir: root,
    entryPoints: [entry.in],
    outfile: path.join('dist', entry.out),
    bundle: true,
    platform: 'node',
    target: 'node26',
    format: 'esm',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    define: {
      __HANGAR_VERSION__: JSON.stringify(version),
      __HANGAR_EXAMPLE_MIGRATION__: JSON.stringify(process.env.HANGAR_EXAMPLE_MIGRATION === '1'),
    },
    banner: {
      js: "import { createRequire as __hangarCreateRequire } from 'node:module';\nconst require = __hangarCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
}
await writeFile(path.join(root, 'dist', 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n');
await writeFile(path.join(root, 'dist', 'VERSION'), version + '\n');
console.log(`Build ${version}: dist/hangar.js, dist/ci-gate.js`);

// panel-web (Angular): paquete aparte con sus propias dependencias (npm ci --prefix packages/panel-web).
const web = path.join(root, 'packages', 'panel-web');
const ng = path.join(web, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
await writeFile(path.join(root, 'dist', 'panel', 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n');
await rm(path.join(root, 'dist', 'panel', 'web'), { recursive: true, force: true });
if (await stat(ng).catch(() => null)) {
  execFileSync(process.execPath, [ng, 'build', '--configuration', 'production'], { cwd: web, stdio: ['ignore', 'ignore', 'inherit'] });
  await cp(path.join(web, 'dist', 'panel-web'), path.join(root, 'dist', 'panel', 'web'), { recursive: true });
  console.log('Panel: dist/panel/api.js y dist/panel/web/');
} else {
  console.log('Panel: dist/panel/api.js (sin web: falta npm ci --prefix packages/panel-web)');
}
