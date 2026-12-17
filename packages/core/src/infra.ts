/**
 * Repo `infra-<servidor>` (plan 1.9): /etc/hangar se sube cada día (`hangar config push`) y en un
 * servidor nuevo se trae con `hangar config restore <repo>`. Los secretos nunca están en el repo:
 * /etc/hangar/.gitignore excluye secrets/ y snippets/.
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { audited } from './audit';
import { hasErrors, loadConfig, type ConfigModel } from './config/load';
import { formatIssue } from './config/source';
import { ForbiddenError, HangarError, InvalidInputError } from './errors';
import { ensureDir, exists, listDir, readText, writeFile } from './fsx';
import { commitEtc } from './gitconfig';
import { createPaths } from './naming';
import { mutate, query, record, type Sys } from './sys';

/** git@host:owner/repo(.git) o https://host/owner/repo(.git). */
export const INFRA_REPO = /^(git@[A-Za-z0-9.-]+:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/;
export const INFRA_BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;

export function assertInfraRepo(repo: string): void {
  if (!INFRA_REPO.test(repo) || repo.includes('..')) throw new InvalidInputError(`repo inválido: "${repo}" (usa git@github.com:<owner>/<repo>.git o https://github.com/<owner>/<repo>.git)`);
}

/**
 * Deja `<llave>.pub` igual a la pública de la llave privada. Con `-i`, ssh ofrece la del `.pub` si
 * existe: en un servidor recuperado, la instalación nueva generó su propio par y el usuario
 * restaura solo la privada, así que el `.pub` viejo haría fallar el push y el restore (D-094).
 */
async function syncPublicKey(sys: Sys, key: string): Promise<void> {
  const r = await query(sys, 'ssh-keygen', ['-y', '-f', key]);
  const derived = r.stdout.trim();
  if (r.exitCode !== 0 || !/^(ssh|ecdsa|sk)-\S+ \S+/.test(derived)) return;
  const pub = `${key}.pub`;
  const [type, body] = derived.split(/\s+/);
  const current = (await readText(pub))?.trim().split(/\s+/) ?? [];
  if (current[0] === type && current[1] === body) return;
  await writeFile(sys, pub, `${type} ${body} hangar-infra\n`, { mode: 0o600 });
  sys.log.info(`${pub} no correspondía a la llave privada: se regeneró`);
}

/** Variables para git con la llave de infra (solo si existe) y un known_hosts propio. */
async function gitEnv(sys: Sys): Promise<Record<string, string>> {
  const key = sys.paths.secretFile('infra-push.key');
  const ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${sys.paths.infraKnownHosts}`];
  if (await exists(key)) {
    await syncPublicKey(sys, key);
    ssh.push('-i', key, '-o', 'IdentitiesOnly=yes');
  }
  return { GIT_SSH_COMMAND: ssh.join(' '), GIT_TERMINAL_PROMPT: '0' };
}

export interface PushResult {
  pushed: boolean;
  repo?: string;
  branch?: string;
  reason?: string;
}

/** `hangar config push`: sube /etc/hangar a infra.repo. Sin infra.repo no hace nada (no falla en cron). */
export async function configPush(sys: Sys, model: ConfigModel): Promise<PushResult> {
  const repo = model.server.infra?.repo;
  if (!repo) return { pushed: false, reason: 'server.yml no tiene infra.repo' };
  assertInfraRepo(repo);
  const branch = model.server.infra?.branch ?? 'main';
  if (!INFRA_BRANCH.test(branch)) throw new InvalidInputError(`rama inválida: ${branch}`);
  return audited(sys, 'config push', { repo, branch }, async () => {
    await commitEtc(sys, 'hangar: cambios pendientes antes del push');
    const r = await mutate(sys, 'git', ['-C', sys.paths.etc, 'push', repo, `HEAD:refs/heads/${branch}`], { env: await gitEnv(sys), timeoutMs: 120_000 });
    if (r.exitCode !== 0) throw new HangarError(`git push a ${repo} falló: ${r.stderr.trim().split('\n').slice(-3).join('\n')}`);
    return { pushed: true, repo, branch };
  });
}

export interface RestoreResult {
  repo: string;
  files: string[];
  apps: string[];
}

const RESTORED = ['server.yml', 'apps', 'nginx', 'templates'];

/**
 * `hangar config restore <repo>`: trae server.yml, apps/, nginx/ y templates/ de un repo
 * infra-<servidor>, los valida y los deja en /etc/hangar con un commit. Si ya hay apps
 * registradas exige --yes (reemplaza la configuración).
 */
export async function configRestore(sys: Sys, repo: string, opts: { yes?: boolean; branch?: string } = {}): Promise<RestoreResult> {
  assertInfraRepo(repo);
  const branch = opts.branch ?? 'main';
  if (!INFRA_BRANCH.test(branch)) throw new InvalidInputError(`rama inválida: ${branch}`);
  const current = (await listDir(sys.paths.appsDir)).filter((n) => n.endsWith('.yml'));
  if (current.length > 0 && !opts.yes) {
    throw new ForbiddenError(`/etc/hangar ya tiene ${current.length} app(s) registradas: config restore reemplaza la configuración. Confirma con --yes`);
  }
  return audited(sys, 'config restore', { repo, branch }, async () => {
    await ensureDir(sys, sys.paths.tmpDir, { mode: 0o770 });
    const tmp = await fs.mkdtemp(path.join(sys.paths.tmpDir, 'infra-'));
    try {
      const stage = path.join(tmp, 'root');
      const clone = path.join(stage, 'etc', 'hangar');
      await fs.mkdir(path.dirname(clone), { recursive: true });
      const r = await query(sys, 'git', ['clone', '-q', '--depth', '1', '--branch', branch, '--', repo, clone], { env: await gitEnv(sys), timeoutMs: 120_000 });
      if (r.exitCode !== 0) throw new HangarError(`no se pudo clonar ${repo}: ${r.stderr.trim().split('\n').slice(-3).join('\n')}`);
      if (!(await exists(path.join(clone, 'server.yml')))) throw new HangarError(`${repo} no tiene server.yml en la raíz`);
      const leaked = (await listDir(clone)).filter((n) => n === 'secrets');
      if (leaked.length > 0) sys.log.warn(`${repo} contiene secrets/: no se restaura (los secretos van aparte)`);
      const staged = await loadConfig(createPaths(stage));
      if (hasErrors(staged.issues)) {
        throw new HangarError(`la configuración de ${repo} tiene errores:\n${staged.issues.filter((i) => i.level === 'error').map(formatIssue).join('\n')}`);
      }
      const files: string[] = [];
      for (const item of RESTORED) {
        const src = path.join(clone, item);
        if (!(await exists(src))) continue;
        const dest = path.join(sys.paths.etc, item);
        if ((await fs.stat(src)).isDirectory()) {
          record(sys, { action: 'write', target: dest, detail: `desde ${repo}` });
          if (!sys.dryRun) {
            await fs.rm(dest, { recursive: true, force: true });
            await fs.cp(src, dest, { recursive: true });
          }
        } else {
          await writeFile(sys, dest, (await readText(src))!, { mode: 0o644 });
        }
        files.push(item);
      }
      await commitEtc(sys, `hangar: config restore desde ${repo}`);
      return { repo, files, apps: [...staged.apps.keys()].sort() };
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}
