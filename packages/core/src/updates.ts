/**
 * Origen de las versiones de hangar (especificación 13): `github:<owner>/<repo>` (GitHub Releases,
 * con token opcional en secrets/github.token si el repo es privado) o `dir:<ruta>` (carpeta local
 * con los paquetes, para la VM de desarrollo).
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { ConfigModel } from './config/load';
import { extractPackage } from './deploy/extract';
import { HangarError, InvalidInputError, NotFoundError } from './errors';
import { ensureDir, exists, readLink, readText } from './fsx';
import type { Sys } from './sys';
import { compareVersions, isValidVersion, parseVersion, VERSION } from './version';

export type UpdateSource = { kind: 'github'; repo: string } | { kind: 'dir'; dir: string };

export function parseSource(text: string | undefined): UpdateSource | undefined {
  if (!text) return undefined;
  const gh = /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(text);
  if (gh) return { kind: 'github', repo: gh[1]! };
  const dir = /^dir:(\/[^\0]*)$/.exec(text);
  if (dir) return { kind: 'dir', dir: dir[1]! };
  throw new InvalidInputError(`updates.source inválido: "${text}" (usa github:<owner>/<repo> o dir:/ruta)`);
}

/**
 * Origen de las actualizaciones: updates.source de server.yml y, si no está, el que trae el
 * paquete instalado en su archivo SOURCE (lo escribe release.yml, D-106).
 */
export async function updateSource(sys: Sys, model: ConfigModel): Promise<UpdateSource | undefined> {
  const configured = model.server.updates?.source;
  if (configured) return parseSource(configured);
  const line = (await readText(path.join(sys.packageDir, 'SOURCE')))?.split('\n')[0]?.trim();
  return line && /^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(line) ? parseSource(line) : undefined;
}

export function normalizeVersion(v: string): string {
  const clean = v.replace(/^v/, '');
  if (!isValidVersion(clean)) throw new InvalidInputError(`versión inválida: ${v}`);
  return clean;
}

export const packageName = (version: string) => `hangar-${version}.tar.gz`;

/** Versión activa: destino de /opt/hangar/current (o la del binario si no hay instalación). */
export async function activeVersion(sys: Sys): Promise<string> {
  const target = await readLink(sys.paths.optCurrent);
  return target ? path.basename(target) : VERSION;
}

async function githubHeaders(sys: Sys, accept = 'application/vnd.github+json'): Promise<Record<string, string>> {
  const token = (await readText(sys.paths.secretFile('github.token')))?.trim();
  return { accept, 'user-agent': 'hangar', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

async function githubJson<T>(sys: Sys, url: string): Promise<T> {
  const res = await sys.net.fetch(url, { headers: await githubHeaders(sys), signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) throw new NotFoundError(`GitHub respondió 404 para ${url} (¿repo privado sin secrets/github.token?)`);
  if (!res.ok) throw new HangarError(`GitHub respondió ${res.status} para ${url}`);
  return (await res.json()) as T;
}

interface GhRelease {
  tag_name: string;
  prerelease: boolean;
  draft: boolean;
  assets: { name: string; url: string; browser_download_url: string }[];
}

/** Versiones publicadas, de la más nueva a la más vieja. Sin prereleases salvo `pre`. */
export async function listVersions(sys: Sys, source: UpdateSource, opts: { pre?: boolean } = {}): Promise<string[]> {
  let versions: string[];
  if (source.kind === 'dir') {
    const names = await fs.readdir(source.dir).catch(() => [] as string[]);
    versions = names.map((n) => /^hangar-(.+)\.tar\.gz$/.exec(n)?.[1]).filter((v): v is string => Boolean(v) && isValidVersion(v!));
  } else {
    const rels = await githubJson<GhRelease[]>(sys, `https://api.github.com/repos/${source.repo}/releases?per_page=100`);
    versions = rels.filter((r) => !r.draft && isValidVersion(r.tag_name)).map((r) => r.tag_name.replace(/^v/, ''));
  }
  return versions.filter((v) => opts.pre || !parseVersion(v).pre).sort((a, b) => compareVersions(b, a));
}

export async function latestVersion(sys: Sys, source: UpdateSource): Promise<string | undefined> {
  return (await listVersions(sys, source))[0];
}

async function download(sys: Sys, url: string, headers: Record<string, string>, out: string): Promise<void> {
  const res = await sys.net.fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(600_000) });
  if (!res.ok || !res.body) throw new HangarError(`no se pudo descargar ${url} (${res.status})`);
  await pipeline(Readable.fromWeb(res.body as WebReadableStream), createWriteStream(out, { mode: 0o600 }));
}

export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of (await fs.open(file)).createReadStream()) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * Descarga el paquete y SHA256SUMS a `dir` y verifica el checksum. Devuelve la ruta del paquete.
 * Un checksum que no coincide borra lo descargado.
 */
export async function fetchPackage(sys: Sys, source: UpdateSource, version: string, dir: string): Promise<string> {
  const name = packageName(version);
  const pkg = path.join(dir, name);
  const sums = path.join(dir, 'SHA256SUMS');
  if (source.kind === 'dir') {
    const src = path.join(source.dir, name);
    if (!(await exists(src))) throw new NotFoundError(`no existe ${src}`);
    await fs.copyFile(src, pkg);
    await fs.copyFile(path.join(source.dir, 'SHA256SUMS'), sums).catch(() => {
      throw new NotFoundError(`no existe ${path.join(source.dir, 'SHA256SUMS')}`);
    });
  } else {
    const rel = await githubJson<GhRelease>(sys, `https://api.github.com/repos/${source.repo}/releases/tags/v${version}`);
    for (const [file, out] of [
      [name, pkg],
      ['SHA256SUMS', sums],
    ] as const) {
      const asset = rel.assets.find((a) => a.name === file);
      if (!asset) throw new NotFoundError(`la versión ${version} no tiene ${file}`);
      // Con token se usa la API (sirve para repos privados); sin token, la descarga pública.
      const headers = await githubHeaders(sys, 'application/octet-stream');
      await download(sys, headers.authorization ? asset.url : asset.browser_download_url, headers, out);
    }
  }
  const expected = parseSums(await fs.readFile(sums, 'utf8')).get(name);
  if (!expected) throw new HangarError(`SHA256SUMS no incluye ${name}`);
  const actual = await sha256File(pkg);
  if (actual !== expected) {
    await fs.rm(pkg, { force: true });
    throw new HangarError(`el checksum de ${name} no coincide (esperado ${expected}, obtenido ${actual}): no se instala`);
  }
  return pkg;
}

/** Extrae el paquete (con las mismas protecciones que una release) y devuelve la carpeta hangar-<versión>. */
export async function unpackPackage(sys: Sys, tarball: string, version: string, dir: string): Promise<string> {
  const dest = path.join(dir, 'pkg');
  await extractPackage(tarball, dest);
  const root = path.join(dest, `hangar-${version}`);
  if (!(await exists(path.join(root, 'VERSION')))) throw new HangarError(`el paquete no tiene hangar-${version}/VERSION`);
  const v = (await fs.readFile(path.join(root, 'VERSION'), 'utf8')).trim();
  if (v !== version) throw new HangarError(`el paquete dice ser la versión ${v}, no ${version}`);
  return root;
}

/** Carpeta temporal propia para una actualización (root, 700). */
export async function updateTmpDir(sys: Sys, version: string): Promise<string> {
  await ensureDir(sys, sys.paths.tmpDir, { mode: 0o770 });
  return fs.mkdtemp(path.join(sys.paths.tmpDir, `update-${version}-`));
}

/** Secciones del CHANGELOG con versión mayor que `from` y hasta `to` incluida. */
export function changelogBetween(text: string, from: string, to: string): string {
  const out: string[] = [];
  let take = false;
  for (const line of text.split('\n')) {
    const m = /^## v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(line);
    if (m) take = compareVersions(m[1]!, from) > 0 && compareVersions(m[1]!, to) <= 0;
    if (take) out.push(line);
  }
  return out.join('\n').trim();
}
