/**
 * Archivos del sistema que genera hangar desde templates/: snippets de Nginx, conf.d/hangar.conf,
 * página de mantenimiento, sudoers, cron, fail2ban y logrotate. Lo usan el instalador y `apply`.
 */
import { randomBytes } from 'node:crypto';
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
  /** Instala el servidor por defecto de Nginx que cierra dominios desconocidos (solo --fresh). */
  defaultSite?: boolean;
  /** Omite Nginx (por ejemplo, si Nginx aún no está instalado). */
  skipNginx?: boolean;
}

function hourParts(hhmm: string): { hour: number; minute: number } {
  const [h, m] = hhmm.split(':').map(Number);
  return { hour: h ?? 0, minute: m ?? 0 };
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
    if (opts.defaultSite) {
      nginxChanges.push({ kind: 'file', file: p.vhostFile('default'), content: await render(sys, 'nginx/default.conf', {}) });
      nginxChanges.push({ kind: 'link', link: p.vhostLink('default'), target: p.vhostFile('default') });
      nginxChanges.push({ kind: 'link', link: p.join('etc/nginx/sites-enabled/default'), target: null });
    }
    changed = (await applyNginxChanges(sys, nginxChanges)) || changed;
  }

  changed = (await writeSudoers(sys, await render(sys, 'sudoers/hangar', {}))) || changed;

  const backup = hourParts(server.backups?.hour ?? DEFAULTS.backups.hour);
  const reset = hourParts(server.schedules?.reset ?? DEFAULTS.reset_hour);
  const cron = await render(sys, 'cron/hangar', { timezone: server.server.timezone, server: server.server.name, backup, reset });
  changed = (await writeFile(sys, p.cronFile, cron, { mode: 0o644 })) || changed;

  if (await exists(p.join('etc/fail2ban'))) {
    const jail = await render(sys, 'fail2ban/hangar.conf', { sshPort: server.server.ssh_port ?? 22 });
    if (await writeFile(sys, p.fail2banJail, jail, { mode: 0o644 })) {
      changed = true;
      await mutate(sys, 'systemctl', ['reload-or-restart', 'fail2ban']);
    }
  }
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

/** Instala sudoers solo si `visudo -c` lo acepta. */
export async function writeSudoers(sys: Sys, content: string): Promise<boolean> {
  const file = sys.paths.sudoersFile;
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
