// Arma el paquete de release (especificación 13): dist/releases/hangar-<versión>.tar.gz y SHA256SUMS.
// Requiere `npm run build` antes (con la misma HANGAR_BUILD_VERSION). Funciona en Windows, macOS y Linux:
// los permisos del paquete se fijan aquí y no dependen del sistema donde se arma.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { create } from 'tar';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = process.env.HANGAR_BUILD_VERSION ?? pkg.version;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`versión inválida: ${version}`);

const built = (await readFile(path.join(root, 'dist', 'VERSION'), 'utf8').catch(() => '')).trim();
if (built !== version) {
  console.error(`dist/ tiene la versión "${built || 'ninguna'}" y se pide ${version}: corre antes npm run build (con HANGAR_BUILD_VERSION=${version}).`);
  process.exit(1);
}

const name = `hangar-${version}`;
const outDir = path.join(root, 'dist', 'releases');
const stage = path.join(outDir, name);
await rm(stage, { recursive: true, force: true });
await mkdir(path.join(stage, 'bin'), { recursive: true });

for (const f of ['hangar.js', 'ci-gate.js', 'package.json']) await cp(path.join(root, 'dist', f), path.join(stage, 'bin', f));
for (const f of ['hangar', 'ci-gate']) await cp(path.join(root, 'installer', 'bin', f), path.join(stage, 'bin', f));
for (const item of ['templates', 'schema', 'installer', 'migrations', 'CHANGELOG.md', 'LICENSE']) {
  const src = path.join(root, item);
  if (await stat(src).catch(() => null)) await cp(src, path.join(stage, item), { recursive: true });
}
// Panel (Etapa 2): panel-api empaquetado y panel-web compilado (especificación 1: /opt/hangar/<versión>/panel/).
if (!(await stat(path.join(root, 'dist', 'panel', 'web', 'index.html')).catch(() => null))) {
  console.error('falta dist/panel/web: corre npm ci --prefix packages/panel-web y después npm run build.');
  process.exit(1);
}
await cp(path.join(root, 'dist', 'panel'), path.join(stage, 'panel'), { recursive: true });
await writeFile(path.join(stage, 'VERSION'), `${version}\n`);
// De dónde viene el paquete (D-106): lo usa el instalador como updates.source, sin preguntarlo.
// En GitHub Actions es el repo que publica la versión; un paquete armado a mano no lo trae.
const source = process.env.HANGAR_PACKAGE_SOURCE ?? (process.env.GITHUB_REPOSITORY ? `github:${process.env.GITHUB_REPOSITORY}` : '');
if (source) {
  if (!/^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source)) throw new Error(`origen inválido: ${source}`);
  await writeFile(path.join(stage, 'SOURCE'), `${source}\n`);
}

// Solo para la prueba de integración de M8: un paquete cuya plantilla de Nginx no pasa nginx -t,
// para comprobar que self-update vuelve sola a la versión anterior.
if (process.env.HANGAR_PACKAGE_BROKEN === '1') {
  const tpl = path.join(stage, 'templates', 'nginx', 'static.conf');
  await writeFile(tpl, `${await readFile(tpl, 'utf8')}\nhangar_directiva_invalida on;\n`);
  console.log('AVISO: paquete roto a propósito (HANGAR_PACKAGE_BROKEN=1)');
}

/** Ejecutables: los scripts de Bash, los lanzadores de bin/ y lo que no tiene extensión en installer/bin. */
function isExecutable(p) {
  const rel = p.replace(/^[^/]+\//, '');
  return rel.endsWith('.sh') || /^(installer\/)?bin\/(hangar|ci-gate)$/.test(rel);
}

const MTIME = new Date('2000-01-01T00:00:00Z');
const tarball = path.join(outDir, `${name}.tar.gz`);
await create(
  {
    gzip: { level: 9 },
    cwd: outDir,
    file: tarball,
    portable: true,
    mtime: MTIME,
    onWriteEntry: (entry) => {
      entry.path = entry.path.replaceAll('\\', '/');
      if (entry.type === 'Directory') entry.mode = 0o755;
      else entry.mode = isExecutable(entry.path) ? 0o755 : 0o644;
      entry.mtime = MTIME;
      entry.uid = 0;
      entry.gid = 0;
    },
  },
  [name],
);

const sum = createHash('sha256').update(await readFile(tarball)).digest('hex');
// SHA256SUMS lleva una línea por paquete de la carpeta: se reemplaza solo la de esta versión.
const sumsFile = path.join(outDir, 'SHA256SUMS');
const others = (await readFile(sumsFile, 'utf8').catch(() => ''))
  .split('\n')
  .filter((l) => l.trim() && !l.trim().endsWith(` ${name}.tar.gz`));
await writeFile(sumsFile, [...others, `${sum}  ${name}.tar.gz`].join('\n') + '\n');
await rm(stage, { recursive: true, force: true });
console.log(`Paquete: dist/releases/${name}.tar.gz\nsha256: ${sum}`);
