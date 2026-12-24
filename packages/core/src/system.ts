/**
 * Archivos del sistema que genera hangar desde templates/: snippets de Nginx, conf.d/hangar.conf,
 * página de mantenimiento, sudoers, cron, fail2ban y logrotate. Lo usan el instalador y `apply`.
 */
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULTS } from './config/resolve';
import type { ResolvedApp, ServerConfig } from './config/types';
import { HangarError } from './errors';
import { ensureDir, exists, listDir, readText, writeFile } from './fsx';
import { applyNginxChanges, type NginxChange } from './nginx/apply';
import { limitZones, renderGlobalConf } from './nginx/global';
import { mutate, query, type Sys } from './sys';
import { factoryTemplatesDir, render, resolveTemplate } from './templates';

export interface SystemFilesOptions {
  /**
   * Instala el servidor por defecto de Nginx que cierra dominios desconocidos, si no hay otro
   * (D-099): un default_server propio del usuario nunca se toca. El de Ubuntu sin modificar sí se
   * reemplaza.
   */
  defaultSite?: boolean;
  /** Omite Nginx (por ejemplo, si Nginx aún no está instalado). */
  skipNginx?: boolean;
}

function hourParts(hhmm: string): { hour: number; minute: number } {
  const [h, m] = hhmm.split(':').map(Number);
  return { hour: h ?? 0, minute: m ?? 0 };
}

/** Zona horaria del sistema (timedatectl o /etc/timezone). Undefined si no se sabe. */
export async function systemTimezone(sys: Sys): Promise<string | undefined> {
  const valid = (tz: string | undefined) => {
    if (!tz) return undefined;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      return undefined;
    }
  };
  const r = await query(sys, 'timedatectl', ['show', '-p', 'Timezone', '--value']);
  const fromCtl = r.exitCode === 0 ? valid(r.stdout.trim()) : undefined;
  return fromCtl ?? valid((await readText(sys.paths.join('etc/timezone')))?.trim());
}

/** Diferencia (ms) entre la hora local de `tz` y UTC en el instante `t`. */
function tzOffset(tz: string, t: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(t))
      .map((p) => [p.type, Number(p.value)]),
  );
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!) - (t - (t % 1000));
}

/**
 * La hora `hm` de la zona `from` expresada en la zona `to`, para el día de `now`. Con horario de
 * verano puede quedar corrida una hora hasta que se vuelvan a escribir los archivos del sistema.
 */
export function convertHour(hm: { hour: number; minute: number }, from: string, to: string, now: Date): { hour: number; minute: number } {
  if (from === to) return hm;
  const day = new Date(now.getTime() + tzOffset(from, now.getTime()));
  const guess = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hm.hour, hm.minute);
  let t = guess - tzOffset(from, guess);
  t = guess - tzOffset(from, t);
  const local = new Date(t + tzOffset(to, t));
  return { hour: local.getUTCHours(), minute: local.getUTCMinutes() };
}

/** Snippets activos en /etc/hangar/snippets (copiados de la plantilla efectiva). */
async function snippetChanges(sys: Sys): Promise<NginxChange[]> {
  const dir = path.join(factoryTemplatesDir(sys), 'snippets');
  const out: NginxChange[] = [];
  for (const f of await listDir(dir)) {
    if (!f.endsWith('.conf')) continue;
    const t = await resolveTemplate(sys, `snippets/${f}`);
    out.push({ kind: 'file', file: path.join(sys.paths.activeSnippetsDir, f), content: t.text });
  }
  return out;
}

/** Escribe todos los archivos del sistema. Idempotente. Devuelve true si algo cambió. */
export async function writeSystemFiles(sys: Sys, server: ServerConfig, apps: Iterable<ResolvedApp>, opts: SystemFilesOptions = {}): Promise<boolean> {
  const p = sys.paths;
  let changed = false;

  changed = (await ensureDir(sys, p.activeSnippetsDir, { mode: 0o755 })) || changed;
  changed = (await ensureDir(sys, p.acmeRoot, { mode: 0o755 })) || changed;
  changed = (await ensureDir(sys, p.maintenanceDir, { mode: 0o755 })) || changed;
  changed = (await ensureDir(sys, p.join('var/log/hangar'), { mode: 0o750, owner: 'root', group: 'hangar' })) || changed;
  changed = (await writeFile(sys, p.maintenancePage, (await resolveTemplate(sys, 'nginx/maintenance.html')).text, { mode: 0o644 })) || changed;

  if (!opts.skipNginx) {
    const nginxChanges: NginxChange[] = [...(await snippetChanges(sys))];
    nginxChanges.push({ kind: 'file', file: p.nginxGlobalConf, content: await renderGlobalConf(sys, limitZones(apps)) });
    const site = opts.defaultSite ? await defaultSiteDecision(sys) : undefined;
    if (site?.install) {
      nginxChanges.push({ kind: 'file', file: p.vhostFile('default'), content: await render(sys, 'nginx/default.conf', {}) });
      nginxChanges.push({ kind: 'link', link: p.vhostLink('default'), target: p.vhostFile('default') });
      if (site.removeStock) nginxChanges.push({ kind: 'link', link: p.join('etc/nginx/sites-enabled/default'), target: null });
    } else if (site?.foreign) {
      sys.log.info(`Nginx ya tiene un servidor por defecto (${site.foreign}): se conserva y hangar no instala el suyo.`);
    }
    changed = (await applyNginxChanges(sys, nginxChanges)) || changed;
  }

  changed = (await writeSudoers(sys, await render(sys, 'sudoers/hangar', {}))) || changed;

  // cron usa la zona del sistema, que hangar no cambia (D-099): las horas se convierten.
  const systemTz = await systemTimezone(sys);
  const toSystem = (hhmm: string) => convertHour(hourParts(hhmm), server.server.timezone, systemTz ?? server.server.timezone, sys.now());
  const backup = toSystem(server.backups?.hour ?? DEFAULTS.backups.hour);
  const reset = toSystem(server.schedules?.reset ?? DEFAULTS.reset_hour);
  const cron = await render(sys, 'cron/hangar', { timezone: server.server.timezone, systemTimezone: systemTz ?? server.server.timezone, server: server.server.name, backup, reset });
  changed = (await writeFile(sys, p.cronFile, cron, { mode: 0o644 })) || changed;

  changed = (await writeFail2banJail(sys, server)) || changed;
  if (await exists(p.join('etc/logrotate.d'))) {
    changed = (await writeFile(sys, p.logrotateFile, await render(sys, 'logrotate/hangar', {}), { mode: 0o644 })) || changed;
  }
  const hookDir = p.join('etc/letsencrypt/renewal-hooks/deploy');
  if (await exists(p.join('etc/letsencrypt'))) {
    await ensureDir(sys, hookDir, { mode: 0o755 });
    const hook = '#!/bin/sh\n# Generado por hangar: recarga Nginx cuando Certbot renueva un certificado.\nnginx -t -q && systemctl reload nginx\n';
    changed = (await writeFile(sys, path.join(hookDir, 'hangar-reload-nginx.sh'), hook, { mode: 0o755 })) || changed;
  }
  return changed;
}

const STOCK_DEFAULT = 'etc/nginx/sites-available/default';

/** Archivos que Nginx carga además de los de hangar: sites-enabled y conf.d. */
async function foreignNginxFiles(sys: Sys): Promise<string[]> {
  const out: string[] = [];
  for (const name of await listDir(sys.paths.nginxSitesEnabled)) if (!name.startsWith('hangar-')) out.push(path.join(sys.paths.nginxSitesEnabled, name));
  for (const name of await listDir(sys.paths.nginxConfD)) if (name.endsWith('.conf') && name !== 'hangar.conf') out.push(path.join(sys.paths.nginxConfD, name));
  return out;
}

/** El archivo declara un `default_server` en el puerto 80. */
export function hasDefaultServer80(conf: string): boolean {
  const text = conf.replace(/#[^\n]*/g, '');
  return [...text.matchAll(/\blisten\s+([^;]+);/g)].some((m) => {
    const parts = m[1]!.trim().split(/\s+/);
    const addr = parts[0]!;
    const port80 = addr === '80' || /:80$/.test(addr);
    return port80 && parts.includes('default_server');
  });
}

/** sites-enabled/default es el de Ubuntu sin cambios (md5 igual al que registra dpkg). */
async function isStockDefault(sys: Sys, file: string): Promise<boolean> {
  const content = await fs.readFile(file).catch(() => undefined);
  if (!content) return false;
  // Según la versión de Ubuntu el archivo es de nginx-common o de nginx. dpkg-query sale con error si
  // uno de los dos no está instalado, pero igual imprime el otro.
  const r = await query(sys, 'dpkg-query', ['-W', '-f=${Conffiles}\n', 'nginx-common', 'nginx']);
  const stock = `/${STOCK_DEFAULT}`;
  const line = r.stdout.split('\n').find((l) => l.trim().startsWith(`${stock} `));
  const md5 = line?.trim().split(/\s+/)[1];
  return md5 !== undefined && createHash('md5').update(content).digest('hex') === md5;
}

export interface DefaultSiteDecision {
  install: boolean;
  /** Quitar sites-enabled/default: es el de Ubuntu sin cambios. */
  removeStock?: boolean;
  /** Archivo con el default_server del usuario, si lo hay. */
  foreign?: string;
}

/** ¿Se puede instalar el servidor por defecto de hangar sin tocar uno del usuario? */
/**
 * Reglas de fail2ban de hangar (SSH y límite de Nginx), si fail2ban está instalado. Recarga
 * fail2ban solo si está corriendo: si se apagó en Seguridad (D-112) no se enciende.
 */
export async function writeFail2banJail(sys: Sys, server: ServerConfig): Promise<boolean> {
  const p = sys.paths;
  if (!(await exists(p.join('etc/fail2ban')))) return false;
  const jail = await render(sys, 'fail2ban/hangar.conf', { sshPort: server.server.ssh_port ?? 22 });
  if (!(await writeFile(sys, p.fail2banJail, jail, { mode: 0o644 }))) return false;
  await mutate(sys, 'systemctl', ['try-reload-or-restart', 'fail2ban']);
  return true;
}

export async function defaultSiteDecision(sys: Sys): Promise<DefaultSiteDecision> {
  const stockLink = sys.paths.join('etc/nginx/sites-enabled/default');
  const removeStock = (await exists(stockLink)) && (await isStockDefault(sys, stockLink));
  if (await exists(sys.paths.vhostFile('default'))) return { install: true, removeStock };
  for (const file of await foreignNginxFiles(sys)) {
    if (file === stockLink && removeStock) continue;
    const content = await readText(file);
    if (content === undefined || !hasDefaultServer80(content)) continue;
    return { install: false, foreign: file };
  }
  return { install: true, removeStock };
}

/**
 * Permisos del panel con los comandos de esta versión, si el módulo está activo (D-127). self-update
 * instala con --no-activate, que no corre el módulo: sin esto el panel nuevo pide comandos que su
 * regla vieja no permite.
 */
export async function writePanelSudoers(sys: Sys): Promise<boolean> {
  if (!(await exists(sys.paths.panelSudoersFile))) return false;
  return writeSudoers(sys, await render(sys, 'panel/sudoers', {}), sys.paths.panelSudoersFile);
}

/** Instala una regla de sudoers solo si `visudo -c` la acepta. */
export async function writeSudoers(sys: Sys, content: string, file = sys.paths.sudoersFile): Promise<boolean> {
  if ((await readText(file)) === content) return false;
  if (sys.dryRun) return writeFile(sys, file, content, { mode: 0o440 });
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.hangar.${randomBytes(4).toString('hex')}`);
  await fs.writeFile(tmp, content, { mode: 0o440 });
  try {
    const check = await query(sys, 'visudo', ['-c', '-q', '-f', tmp]);
    if (check.exitCode !== 0) throw new HangarError(`sudoers inválido, no se instala: ${check.stderr || check.stdout}`);
  } finally {
    await fs.rm(tmp, { force: true });
  }
  return writeFile(sys, file, content, { mode: 0o440, owner: 'root', group: 'root' });
}
