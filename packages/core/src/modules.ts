/**
 * Módulos opcionales (especificación 13): `modules` en server.yml y la parte del instalador de
 * cada uno en installer/modules/<módulo>.sh. Deshabilitar nunca borra datos.
 */
import path from 'node:path';
import { parseDocument } from 'yaml';
import { audited } from './audit';
import { hasErrors, loadConfig } from './config/load';
import { HangarError, InvalidInputError, NotFoundError } from './errors';
import { listDir, readText, writeFile } from './fsx';
import { certMode, ensureCertificate } from './certs';
import { commitEtc } from './gitconfig';
import { PANEL_CERT_NAME } from './naming';
import { panelAccess } from './panel/access';
import { mutate, type Sys } from './sys';

export const MODULE_NAME = /^[a-z][a-z0-9-]{0,30}$/;

export function modulesDir(sys: Sys): string {
  return path.join(sys.packageDir, 'installer', 'modules');
}

/** Módulos que trae esta versión de hangar. */
export async function availableModules(sys: Sys): Promise<string[]> {
  return (await listDir(modulesDir(sys)))
    .filter((n) => n.endsWith('.sh'))
    .map((n) => n.slice(0, -3))
    .filter((n) => MODULE_NAME.test(n))
    .sort();
}

export interface ModuleStatus {
  module: string;
  enabled: boolean;
  available: boolean;
}

export async function listModules(sys: Sys): Promise<ModuleStatus[]> {
  const model = await loadConfig(sys.paths);
  const configured = model.server.modules ?? {};
  const available = await availableModules(sys);
  const names = [...new Set([...available, ...Object.keys(configured)])].sort();
  return names.map((m) => ({ module: m, enabled: configured[m] === true, available: available.includes(m) }));
}

async function setFlag(sys: Sys, module: string, enabled: boolean): Promise<boolean> {
  const file = sys.paths.serverYml;
  const text = await readText(file);
  if (text === undefined) throw new NotFoundError(`no existe ${file}`);
  const doc = parseDocument(text);
  if (doc.getIn(['modules', module]) === enabled) return false;
  doc.setIn(['modules', module], enabled);
  const changed = await writeFile(sys, file, doc.toString(), { mode: 0o644 });
  if (!sys.dryRun && hasErrors((await loadConfig(sys.paths)).issues)) {
    await writeFile(sys, file, text, { mode: 0o644 });
    throw new HangarError('server.yml quedaría inválido: no se cambia');
  }
  return changed;
}

/**
 * Datos de server.yml que necesita el instalador del panel (D-098): el modo de acceso, las redes
 * permitidas y, en modo ip, el dominio con su certificado, que se emite como el de una app.
 */
async function panelEnv(sys: Sys): Promise<Record<string, string>> {
  const model = await loadConfig(sys.paths);
  const r = panelAccess(model.server);
  if (!r.access) throw new InvalidInputError(`server.yml: ${r.issues.join('; ')}`);
  const env: Record<string, string> = { PANEL_ACCESS: r.access.mode, PANEL_NETWORKS: r.access.networks.join(',') };
  if (r.access.mode === 'ip') {
    const domain = r.access.domain!;
    const cert = await ensureCertificate(sys, { certName: PANEL_CERT_NAME, domains: [domain], email: model.server.server.email, mode: certMode(model.server) });
    if (cert.action === 'issued' || cert.action === 'self-signed') sys.log.info(`  certificado de ${domain} listo`);
    Object.assign(env, { PANEL_DOMAIN: domain, PANEL_CERT: cert.paths.fullchain, PANEL_KEY: cert.paths.privkey });
  }
  return env;
}

async function runScript(sys: Sys, module: string, action: 'enable' | 'disable'): Promise<string> {
  const script = path.join(modulesDir(sys), `${module}.sh`);
  const extra = module === 'panel' && action === 'enable' ? await panelEnv(sys) : {};
  const r = await mutate(sys, 'bash', [script, action], { env: { DRY_RUN: sys.dryRun ? '1' : '0', ...extra }, timeoutMs: 1_800_000 }, `módulo ${module}`);
  if (r.exitCode !== 0) throw new HangarError(`el instalador del módulo ${module} falló: ${(r.stderr || r.stdout).trim().split('\n').slice(-5).join('\n')}`);
  // Los avisos del script van a stderr: sin esto se pierden cuando el módulo termina bien.
  for (const line of r.stderr.split('\n')) if (line.startsWith('aviso: ')) sys.log.warn(line.slice('aviso: '.length));
  return r.stdout;
}

export interface ModuleResult {
  module: string;
  enabled: boolean;
  changed: boolean;
  output: string;
}

/**
 * `hangar module enable|disable <módulo>`. Al activar, primero corre el instalador y recién
 * después marca el módulo (si la instalación falla, server.yml no cambia). Al desactivar, al revés.
 */
export async function setModule(sys: Sys, module: string, enabled: boolean): Promise<ModuleResult> {
  if (!MODULE_NAME.test(module)) throw new InvalidInputError(`nombre de módulo inválido: ${module}`);
  const available = await availableModules(sys);
  if (!available.includes(module)) {
    throw new NotFoundError(`esta versión de hangar no trae el módulo "${module}" (disponibles: ${available.join(', ') || 'ninguno'})`);
  }
  return audited(sys, enabled ? 'module enable' : 'module disable', { module }, async () => {
    let output: string;
    let changed: boolean;
    if (enabled) {
      output = await runScript(sys, module, 'enable');
      changed = await setFlag(sys, module, true);
    } else {
      changed = await setFlag(sys, module, false);
      output = await runScript(sys, module, 'disable');
    }
    await commitEtc(sys, `hangar: módulo ${module} ${enabled ? 'activado' : 'desactivado'}`);
    return { module, enabled, changed, output };
  });
}
