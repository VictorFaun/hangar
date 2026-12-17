import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RealRunner } from '../src/exec';

describe('RealRunner', () => {
  it('devuelve el código y la salida de un comando', async () => {
    const r = await new RealRunner().run(process.execPath, ['-e', 'process.stdout.write("hola"); process.exit(3)']);
    expect(r.exitCode).toBe(3);
    expect(r.stdout).toBe('hola');
  });

  it('si el comando no arranca (cwd que no existe), stderr dice por qué', async () => {
    const r = await new RealRunner().run(process.execPath, ['-v'], { cwd: path.join(tmpdir(), 'hangar-cwd-que-no-existe') });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toMatch(/^no se pudo ejecutar .+ -v: /);
  });
});
