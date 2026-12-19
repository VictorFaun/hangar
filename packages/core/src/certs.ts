/**
 * Certificados (plan 1.4). Modos: letsencrypt, letsencrypt-staging y self-signed.
 * Se piden por HTTP con el webroot común /var/www/hangar/acme; el `--cert-name` es `hangar-<unidad>-<entorno>`.
 */
import path from 'node:path';
import type { CertMode, ServerConfig } from './config/types';
import { HangarError } from './errors';
import { ensureDir, exists, listDir, readText, remove, writeFile } from './fsx';
import { mutate, query, type Sys } from './sys';

export interface CertPaths {
  fullchain: string;
  privkey: string;
}

export function certMode(server: ServerConfig): CertMode {
  return server.certs?.mode ?? 'letsencrypt';
}

export function certPaths(sys: Sys, mode: CertMode, certName: string): CertPaths {
  const dir = mode === 'self-signed' ? sys.paths.selfSignedDir(certName) : sys.paths.letsencryptLive(certName);
  return { fullchain: path.join(dir, 'fullchain.pem'), privkey: path.join(dir, 'privkey.pem') };
}

/** Dominios (SAN) de un certificado PEM. */
export async function certDomains(sys: Sys, fullchain: string): Promise<string[] | undefined> {
  if (!(await exists(fullchain))) return undefined;
  const r = await query(sys, 'openssl', ['x509', '-in', fullchain, '-noout', '-ext', 'subjectAltName']);
  if (r.exitCode !== 0) return undefined;
  return [...r.stdout.matchAll(/DNS:([^,\s]+)/g)].map((m) => m[1]!.toLowerCase());
}

/** Fecha de vencimiento de un certificado. */
export async function certExpiry(sys: Sys, fullchain: string): Promise<Date | undefined> {
  const r = await query(sys, 'openssl', ['x509', '-in', fullchain, '-noout', '-enddate']);
  const m = /notAfter=(.+)/.exec(r.stdout);
  return m ? new Date(m[1]!) : undefined;
}

function covers(have: string[] | undefined, want: string[]): boolean {
  if (!have) return false;
  return want.every((d) => have.includes(d));
}

/**
 * Busca en /etc/letsencrypt/live un certificado que ya cubra los dominios (instalaciones
 * anteriores a hangar): se reutiliza en vez de pedir otro.
 */
export async function findExistingCert(sys: Sys, domains: string[]): Promise<string | undefined> {
  const live = path.join(sys.paths.letsencryptDir, 'live');
  for (const name of await listDir(live)) {
    if (name === 'README') continue;
    const have = await certDomains(sys, path.join(live, name, 'fullchain.pem'));
    if (covers(have, domains)) return name;
  }
  return undefined;
}

export interface CertRequest {
  certName: string;
  domains: string[];
  email: string;
  mode: CertMode;
}

export interface CertResult {
  paths: CertPaths;
  certName: string;
  action: 'existing' | 'reused' | 'issued' | 'self-signed' | 'planned';
}

/**
 * Certificado que ya cubre todos los dominios, sin emitir nada: el propio de hangar,
 * el reutilizado guardado en state.json o uno de otra instalación en /etc/letsencrypt/live.
 */
export async function existingCertificate(sys: Sys, req: CertRequest, reuseName?: string): Promise<CertResult | undefined> {
  if (req.mode === 'self-signed') {
    const want = req.domains.join('\n') + '\n';
    for (const name of [req.certName, reuseName].filter((n): n is string => Boolean(n))) {
      const paths = certPaths(sys, 'self-signed', name);
      const ok = (await readText(path.join(path.dirname(paths.fullchain), 'domains'))) === want && (await exists(paths.fullchain)) && (await exists(paths.privkey));
      if (ok) return { paths, certName: name, action: name === req.certName ? 'existing' : 'reused' };
    }
    return undefined;
  }
  for (const name of [req.certName, reuseName].filter((n): n is string => Boolean(n))) {
    const paths = certPaths(sys, req.mode, name);
    if (covers(await certDomains(sys, paths.fullchain), req.domains)) {
      return { paths, certName: name, action: name === req.certName ? 'existing' : 'reused' };
    }
  }
  const found = await findExistingCert(sys, req.domains);
  return found ? { paths: certPaths(sys, req.mode, found), certName: found, action: 'reused' } : undefined;
}

/** Asegura un certificado que cubra los dominios. Requiere el vhost HTTP con acme.conf ya activo. */
export async function ensureCertificate(sys: Sys, req: CertRequest, reuseName?: string): Promise<CertResult> {
  if (req.mode === 'self-signed') return (await existingCertificate(sys, req, reuseName)) ?? ensureSelfSigned(sys, req);

  const have = await existingCertificate(sys, req, reuseName);
  if (have) return have;

  const args = [
    'certonly',
    '--webroot',
    '-w',
    sys.paths.acmeRoot,
    '--cert-name',
    req.certName,
    ...req.domains.flatMap((d) => ['-d', d]),
    '--non-interactive',
    '--agree-tos',
    '-m',
    req.email,
    '--keep-until-expiring',
    '--expand',
  ];
  if (req.mode === 'letsencrypt-staging') args.push('--staging');
  const r = await mutate(sys, 'certbot', args, { timeoutMs: 180_000 });
  if (r.exitCode !== 0) {
    throw new HangarError(`certbot no pudo emitir el certificado de ${req.domains.join(', ')}:\n${(r.stderr || r.stdout).trim().split('\n').slice(-8).join('\n')}`);
  }
  return { paths: certPaths(sys, req.mode, req.certName), certName: req.certName, action: sys.dryRun ? 'planned' : 'issued' };
}

async function ensureSelfSigned(sys: Sys, req: CertRequest): Promise<CertResult> {
  const paths = certPaths(sys, 'self-signed', req.certName);
  const dir = path.dirname(paths.fullchain);
  const domainsFile = path.join(dir, 'domains');
  const want = req.domains.join('\n') + '\n';
  if ((await readText(domainsFile)) === want && (await exists(paths.fullchain)) && (await exists(paths.privkey))) {
    return { paths, certName: req.certName, action: 'existing' };
  }
  await ensureDir(sys, dir, { mode: 0o700, owner: 'root', group: 'root' });
  const san = req.domains.map((d) => `DNS:${d}`).join(',');
  const r = await mutate(sys, 'openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '825',
    '-subj',
    `/CN=${req.domains[0]}`,
    '-addext',
    `subjectAltName=${san}`,
    '-keyout',
    paths.privkey,
    '-out',
    paths.fullchain,
  ]);
  if (r.exitCode !== 0) throw new HangarError(`no se pudo crear el certificado autofirmado: ${r.stderr}`);
  await writeFile(sys, domainsFile, want, { mode: 0o600 });
  return { paths, certName: req.certName, action: 'self-signed' };
}

/** Borra el certificado propio de un entorno (no los reutilizados de otras instalaciones). */
export async function deleteCertificate(sys: Sys, mode: CertMode, certName: string): Promise<void> {
  if (mode === 'self-signed') {
    await remove(sys, sys.paths.selfSignedDir(certName), { recursive: true });
    return;
  }
  if (!(await exists(sys.paths.letsencryptLive(certName)))) return;
  await mutate(sys, 'certbot', ['delete', '--cert-name', certName, '--non-interactive']);
}
