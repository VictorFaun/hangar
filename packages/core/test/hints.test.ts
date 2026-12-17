import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hintFor, mysql2Warning, readTail } from '../src/hints';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function release(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'hangar-hints-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content);
  }
  return dir;
}

const PKG = JSON.stringify({ dependencies: { mysql2: '^3.26.6' } });

describe('problemas conocidos', () => {
  it('reconoce el error de mysql2 con MySQL 8 sin TLS, con sus distintos mensajes', () => {
    for (const text of [
      "Server requested authentication using caching_sha2_password, which needs the server's RSA public key.",
      'Error: Public Key Retrieval is not allowed',
      'set allowPublicKeyRetrieval to true',
    ]) {
      expect(hintFor(text)).toContain('allowPublicKeyRetrieval: true');
    }
    expect(hintFor('ECONNREFUSED 127.0.0.1:3306')).toBeUndefined();
    expect(hintFor(undefined)).toBeUndefined();
  });

  it('readTail lee solo el final del archivo', async () => {
    const dir = await release({ 'error.log': `${'x'.repeat(5000)}FINAL` });
    expect(await readTail(path.join(dir, 'error.log'), 5)).toBe('FINAL');
    expect(await readTail(path.join(dir, 'no-existe.log'))).toBeUndefined();
  });

  it('avisa en el deploy si la app usa mysql2 sin allowPublicKeyRetrieval ni ssl', async () => {
    const sin = await release({ 'package.json': PKG, 'server.js': "require('mysql2').createPool({ host: process.env.DB_HOST })" });
    expect(await mysql2Warning(sin)).toMatch(/^la app usa mysql2 .* allowPublicKeyRetrieval: true/);

    const con = await release({ 'package.json': PKG, 'src/db.ts': 'createPool({ allowPublicKeyRetrieval: true })' });
    expect(await mysql2Warning(con)).toBeUndefined();
    const tls = await release({ 'package.json': PKG, 'dist/main.js': 'createPool({ ssl: { ca } })' });
    expect(await mysql2Warning(tls)).toBeUndefined();

    // El código de node_modules no cuenta (mysql2 menciona la opción en su propio código).
    const soloDeps = await release({ 'package.json': PKG, 'server.js': 'pool()', 'node_modules/mysql2/index.js': 'allowPublicKeyRetrieval' });
    expect(await mysql2Warning(soloDeps)).toBeDefined();

    const sinMysql2 = await release({ 'package.json': JSON.stringify({ dependencies: { pg: '^8' } }), 'server.js': '' });
    expect(await mysql2Warning(sinMysql2)).toBeUndefined();
  });
});
