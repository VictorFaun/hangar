/**
 * `hangar vars list|set|unset|edit <ref>@<env>` (plan 1.5). Antes de cada cambio se guarda
 * una copia cifrada del .env anterior, y la API se recarga sin redesplegar.
 */
import { audited } from '../audit';
import { findUnit, type ConfigModel } from '../config/load';
import type { ResolvedEnv } from '../config/types';
import { HangarError, InvalidInputError } from '../errors';
import { isDir } from '../fsx';
import { withEnvLock } from '../lock';
import { RE, type Ref } from '../naming';
import { pm2List, startOrReload, writeEcosystem } from '../pm2';
import { readState } from '../state';
import type { Sys } from '../sys';
import { backupEnvFile, idOf, maskedList, parseLine, readEnvFile, setUserVar, unsetUserVar, writeEnvFile, type EnvFile } from '../vars';

function varsUnit(model: ConfigModel, ref: Ref & { env: string }): ResolvedEnv {
  const u = findUnit(model, ref);
  if (u.type !== 'api') throw new InvalidInputError(`${u.ref} es una web: no tiene .env (su configuración pública va en public_config)`);
  return u;
}

async function envOf(sys: Sys, u: ResolvedEnv): Promise<EnvFile> {
  const f = await readEnvFile(sys, idOf(u));
  if (!f) throw new HangarError(`${u.ref} aún no tiene .env: corre hangar apply ${u.ref}`);
  return f;
}

/** Recarga la API con las variables nuevas si está corriendo (plan 1.5: sin redesplegar). */
export async function reloadIfRunning(sys: Sys, u: ResolvedEnv): Promise<boolean> {
  const state = await readState(sys);
  if (state.units[u.vhost]?.paused || !u.enabled) return false;
  const current = sys.paths.currentLink(idOf(u));
  if (!(await isDir(current))) return false;
  const changed = await writeEcosystem(sys, u, current);
  const running = (await pm2List(sys)).some((p) => p.name === u.vhost);
  if (!running && !changed) return false;
  if (running || changed) await startOrReload(sys, u);
  return true;
}

export async function varsList(sys: Sys, model: ConfigModel, ref: Ref & { env: string }) {
  const u = varsUnit(model, ref);
  const f = await envOf(sys, u);
  const list = maskedList(f);
  const overridden = Object.keys(u.vars);
  return { ref: u.ref, vars: list, registry: overridden };
}

/** Parsea `CLAVE=valor` de la línea de comandos. */
export function parseAssignment(arg: string): { key: string; value: string } {
  const i = arg.indexOf('=');
  if (i <= 0) throw new InvalidInputError(`usa CLAVE=valor (recibí "${arg.slice(0, 40)}")`);
  const key = arg.slice(0, i);
  if (!RE.envKey.test(key)) throw new InvalidInputError(`nombre de variable inválido: "${key}"`);
  return { key, value: arg.slice(i + 1) };
}

async function saveEnv(sys: Sys, u: ResolvedEnv, before: EnvFile, after: EnvFile, reason: string): Promise<{ changed: boolean; reloaded: boolean }> {
  const changedText = JSON.stringify(before) !== JSON.stringify(after);
  if (!changedText) return { changed: false, reloaded: false };
  await backupEnvFile(sys, idOf(u), reason);
  await writeEnvFile(sys, idOf(u), after);
  const reloaded = await reloadIfRunning(sys, u);
  return { changed: true, reloaded };
}

export async function varsSet(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, assignments: string[]) {
  const u = varsUnit(model, ref);
  const pairs = assignments.map(parseAssignment);
  if (pairs.length === 0) throw new InvalidInputError('indica al menos una variable: CLAVE=valor');
  return audited(sys, 'vars set', { ref: u.ref, keys: pairs.map((p) => p.key) }, () =>
    withEnvLock(sys, u.vhost, async () => {
      const before = await envOf(sys, u);
      let f = before;
      for (const p of pairs) f = setUserVar(f, p.key, p.value);
      for (const p of pairs) if (p.key in u.vars) sys.log.warn(`${p.key} también está en vars del registro: ese valor es el que recibe la app`);
      return { ref: u.ref, keys: pairs.map((p) => p.key), ...(await saveEnv(sys, u, before, f, 'vars')) };
    }),
  );
}

export async function varsUnset(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, keys: string[]) {
  const u = varsUnit(model, ref);
  if (keys.length === 0) throw new InvalidInputError('indica al menos una variable');
  for (const k of keys) if (!RE.envKey.test(k)) throw new InvalidInputError(`nombre de variable inválido: "${k}"`);
  return audited(sys, 'vars unset', { ref: u.ref, keys }, () =>
    withEnvLock(sys, u.vhost, async () => {
      const before = await envOf(sys, u);
      let f = before;
      const missing: string[] = [];
      for (const k of keys) {
        const r = unsetUserVar(f, k);
        if (!r.removed) missing.push(k);
        f = r.file;
      }
      return { ref: u.ref, keys, missing, ...(await saveEnv(sys, u, before, f, 'vars')) };
    }),
  );
}

/** Texto del bloque del usuario, para abrirlo en el editor. */
export async function varsEditText(sys: Sys, model: ConfigModel, ref: Ref & { env: string }): Promise<string> {
  const u = varsUnit(model, ref);
  const f = await envOf(sys, u);
  const header = [
    `# Variables propias de ${u.ref}. Una por línea: CLAVE=valor.`,
    '# Las que genera hangar (PORT, DB_*, etc.) no se editan aquí.',
  ];
  return [...header, ...f.userLines].join('\n') + '\n';
}

/** Valida el texto editado y lo guarda como bloque del usuario. */
export function parseUserBlock(text: string, generatedKeys: string[]): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    if (i < 2 && line.startsWith('# Variables propias de') || (i < 2 && line.startsWith('# Las que genera hangar'))) return;
    if (line.trim() === '' || line.trim().startsWith('#')) {
      out.push(line);
      return;
    }
    const e = parseLine(line);
    if (!e) throw new InvalidInputError(`línea ${i + 1}: no es CLAVE=valor: "${line.slice(0, 40)}"`);
    if (generatedKeys.includes(e.key)) throw new InvalidInputError(`línea ${i + 1}: ${e.key} la genera hangar`);
    if (seen.has(e.key)) throw new InvalidInputError(`línea ${i + 1}: ${e.key} está repetida`);
    seen.add(e.key);
    out.push(line);
  });
  while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop();
  return out;
}

export async function varsEditSave(sys: Sys, model: ConfigModel, ref: Ref & { env: string }, text: string) {
  const u = varsUnit(model, ref);
  return audited(sys, 'vars edit', { ref: u.ref }, () =>
    withEnvLock(sys, u.vhost, async () => {
      const before = await envOf(sys, u);
      const userLines = parseUserBlock(text, before.generated.map((e) => e.key));
      const after: EnvFile = { ...before, userLines };
      return { ref: u.ref, ...(await saveEnv(sys, u, before, after, 'vars')) };
    }),
  );
}
