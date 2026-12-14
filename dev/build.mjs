// Empaqueta hangar y ci-gate en un archivo JS cada uno (dist/hangar.js, dist/ci-gate.js).
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = process.env.HANGAR_BUILD_VERSION ?? pkg.version;

const entries = [
  { in: 'packages/cli/src/main.ts', out: 'hangar.js' },
  { in: 'packages/ci-gate/src/main.ts', out: 'ci-gate.js' },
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
