import { readFile, stat } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { readAudit } from '../src/audit';
import { readDoctorMemory } from '../src/doctor';
import { listSecrets, setSecret, unsetSecret } from '../src/secrets';
import { testEnv, type TestEnv } from './helpers';

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

describe('secretos del servidor (D-108)', () => {
  it('solo los de la lista; valores de una línea; nunca se listan', async () => {
    env = await testEnv();
    for (const bad of ['rclone.conf', 'infra-push.key', '../server.yml', 'github.token/x', '']) await expect(setSecret(env.sys, bad, 'x')).rejects.toThrow(/desconocido/);
    await expect(setSecret(env.sys, 'github.token', '')).rejects.toThrow(/vacío/);
    await expect(setSecret(env.sys, 'github.token', 'a\nb')).rejects.toThrow(/una sola línea/);
    await expect(setSecret(env.sys, 'github.token', 'x'.repeat(5000))).rejects.toThrow(/4096/);

    expect((await listSecrets(env.sys)).map((s) => [s.name, s.set])).toEqual([
      ['github.token', false],
      ['smtp.password', false],
      ['telegram.token', false],
    ]);
    expect(await setSecret(env.sys, 'github.token', 'ghp_prueba\n')).toEqual({ name: 'github.token', changed: true });
    expect(await setSecret(env.sys, 'github.token', 'ghp_prueba')).toEqual({ name: 'github.token', changed: false });
    const file = env.sys.paths.secretFile('github.token');
    expect(await readFile(file, 'utf8')).toBe('ghp_prueba\n');
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    const listed = await listSecrets(env.sys);
    expect(listed.find((s) => s.name === 'github.token')?.set).toBe(true);
    expect(JSON.stringify(listed)).not.toContain('ghp_prueba');

    const audit = await readAudit(env.sys, { command: 'secret set' });
    expect(audit.map((a) => a.args)).toEqual([{ name: 'github.token' }, { name: 'github.token' }]);
    expect(JSON.stringify(audit)).not.toContain('ghp_prueba');

    expect(await unsetSecret(env.sys, 'github.token')).toEqual({ name: 'github.token', changed: true });
    expect(await unsetSecret(env.sys, 'github.token')).toEqual({ name: 'github.token', changed: false });
  });

  it('cambiar el token de GitHub olvida la última consulta de versión', async () => {
    env = await testEnv();
    await env.put('var/lib/hangar/doctor.json', JSON.stringify({ version_check: { at: '2026-12-19T00:00:00Z' }, restarts: { x: 1 } }));
    await setSecret(env.sys, 'smtp.password', 'clave');
    expect((await readDoctorMemory(env.sys)).version_check).toBeDefined();
    await setSecret(env.sys, 'github.token', 'ghp_nuevo');
    expect(await readDoctorMemory(env.sys)).toEqual({ restarts: { x: 1 } });
  });

  it('--dry-run no escribe', async () => {
    env = await testEnv();
    const sys = { ...env.sys, dryRun: true };
    expect(await setSecret(sys, 'telegram.token', '123:abc')).toEqual({ name: 'telegram.token', changed: true });
    expect((await listSecrets(env.sys)).every((s) => !s.set)).toBe(true);
  });
});
