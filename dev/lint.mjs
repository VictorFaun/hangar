// Lint completo: ESLint, chequeo de tipos, ShellCheck y actionlint.
// ShellCheck se usa del PATH. Si no está, se omite con un aviso, salvo con HANGAR_LINT_STRICT=1 (CI).
import { execFileSync, spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.env.HANGAR_LINT_STRICT === '1';
let failed = false;

function run(label, cmd, args) {
  console.log(`\n== ${label}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    failed = true;
    console.error(`✗ ${label} falló`);
  } else {
    console.log(`✓ ${label}`);
  }
}

async function walk(dir, filter, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, filter, out);
    else if (await filter(full)) out.push(full);
  }
  return out;
}

run('ESLint', process.execPath, [path.join(root, 'node_modules/eslint/bin/eslint.js'), '.']);
run('TypeScript', process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json', '--noEmit']);

// ShellCheck
const shellFiles = (
  await Promise.all(
    ['installer', 'scripts', 'templates', 'examples', 'dev'].map((d) =>
      walk(path.join(root, d), async (f) => {
        if (f.endsWith('.sh')) return true;
        if (path.extname(f) !== '') return false;
        const head = (await readFile(f, 'utf8')).slice(0, 40);
        return head.startsWith('#!/bin/bash') || head.startsWith('#!/usr/bin/env bash') || head.startsWith('#!/bin/sh');
      }),
    ),
  )
).flat();
console.log('\n== ShellCheck');
function hasCommand(cmd) {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const hasShellcheck = hasCommand('shellcheck');
if (!hasShellcheck) {
  if (strict) {
    console.error('✗ shellcheck no está instalado');
    failed = true;
  } else {
    console.warn('! shellcheck no está en el PATH: se omite (corre en ci.yml y en la VM)');
  }
} else if (shellFiles.length > 0) {
  const r = spawnSync('shellcheck', ['-x', '-S', 'style', ...shellFiles.map((f) => path.relative(root, f))], {
    cwd: root,
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    failed = true;
    console.error('✗ ShellCheck falló');
  } else console.log(`✓ ShellCheck (${shellFiles.length} archivos)`);
} else console.log('✓ ShellCheck (sin archivos)');

// actionlint (WASM, funciona en cualquier sistema). Los workflows de deploy de las apps (templates/ci)
// se revisan ya armados en packages/core/test/ci.test.ts, porque son plantillas.
console.log('\n== actionlint');
const { createLinter } = await import('actionlint');
const lint = await createLinter();
const wfDir = path.join(root, '.github', 'workflows');
const workflows = await walk(wfDir, async (f) => f.endsWith('.yml') || f.endsWith('.yaml'));
let wfErrors = 0;
for (const f of workflows) {
  const rel = path.relative(root, f).replaceAll('\\', '/');
  const results = lint(await readFile(f, 'utf8'), rel);
  for (const r of results) {
    wfErrors++;
    console.error(`${rel}:${r.line}:${r.column}: ${r.message} [${r.kind}]`);
  }
}
if (wfErrors > 0) {
  failed = true;
  console.error(`✗ actionlint: ${wfErrors} errores`);
} else console.log(`✓ actionlint (${workflows.length} workflows)`);

process.exit(failed ? 1 : 0);
