import { readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDir, exists, move, remove, symlinkAtomic, writeFile } from '../src/fsx';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv;
afterEach(async () => env?.cleanup());

describe('fsx', () => {
  it('escribe solo si cambia y registra el diff', async () => {
    env = await testEnv();
    const f = path.join(env.root, 'a.conf');
    expect(await writeFile(env.sys, f, 'uno\n')).toBe(true);
    expect(await writeFile(env.sys, f, 'uno\n')).toBe(false);
    expect(await writeFile(env.sys, f, 'dos\n')).toBe(true);
    expect(await readFile(f, 'utf8')).toBe('dos\n');
    const writes = env.sys.changes.filter((c) => c.action === 'write');
    expect(writes).toHaveLength(2);
    expect(writes[1]!.diff).toContain('-uno');
    expect(writes[1]!.diff).toContain('+dos');
  });

  it('oculta el contenido de archivos secretos', async () => {
    env = await testEnv();
    await writeFile(env.sys, path.join(env.root, '.env'), 'DB_PASSWORD=secreta\n', { secret: true, mode: 0o600 });
    expect(env.sys.changes[0]!.diff).toBeUndefined();
    expect(JSON.stringify(env.sys.changes)).not.toContain('secreta');
  });

  it('en --dry-run no escribe nada', async () => {
    env = await testEnv({ dryRun: true });
    const f = path.join(env.root, 'x', 'b.conf');
    await ensureDir(env.sys, path.dirname(f));
    expect(await writeFile(env.sys, f, 'hola')).toBe(true);
    expect(await exists(f)).toBe(false);
    expect(env.sys.changes.map((c) => c.action)).toEqual(['mkdir', 'write']);
  });

  it('cambia symlinks de forma atómica y es idempotente', async () => {
    env = await testEnv();
    await ensureDir(env.sys, path.join(env.root, 'r1'));
    await ensureDir(env.sys, path.join(env.root, 'r2'));
    const link = path.join(env.root, 'current');
    expect(await symlinkAtomic(env.sys, path.join(env.root, 'r1'), link)).toBe(true);
    expect(await symlinkAtomic(env.sys, path.join(env.root, 'r1'), link)).toBe(false);
    expect(await symlinkAtomic(env.sys, path.join(env.root, 'r2'), link)).toBe(true);
    expect(path.resolve(env.root, await readlink(link))).toBe(path.join(env.root, 'r2'));
  });

  it('mueve y borra', async () => {
    env = await testEnv();
    const a = await env.put('a/f.txt', 'x');
    const b = path.join(env.root, 'b', 'f.txt');
    expect(await move(env.sys, a, b)).toBe(true);
    expect(await exists(b)).toBe(true);
    expect(await remove(env.sys, path.join(env.root, 'b'), { recursive: true })).toBe(true);
    expect(await remove(env.sys, path.join(env.root, 'b'))).toBe(false);
  });
});
