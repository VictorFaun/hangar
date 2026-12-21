/**
 * Ejecuta localmente los pasos `run:` de los workflows de deploy (templates/ci), con el mismo shell que
 * GitHub (`bash --noprofile --norc -eo pipefail`). Lo usan las pruebas de workflows y la de M7.
 */
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa, execaSync } from 'execa';
import { parse } from 'yaml';
import { renderString } from '../../packages/core/src/templates';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

export interface Job {
  needs?: string[];
  environment?: string;
  concurrency?: unknown;
  outputs?: Record<string, string>;
  defaults?: unknown;
  steps: Step[];
}

export interface Workflow {
  on: Record<string, unknown>;
  env?: Record<string, string>;
  jobs: Record<string, Job>;
}

/** Valores de ejemplo para armar los workflows de templates/ci como lo hace `hangar ci setup`. */
export const SAMPLE = {
  version: '1.0.0',
  revision: 2,
  ref: 'demo',
  name: 'Deploy',
  server: 'hostinger1',
  prefix: 'HOSTINGER1',
  app: 'demo',
  component: '',
  branches: ['"main"', '"qa"'],
  paths: '',
  workingDirectory: '"."',
  node: '24',
  build: '"true"',
  buildCommand: '"npm run build"',
  output: '"www"',
  testCommand: '"npm test --if-present"',
};

/** Texto del workflow armado desde templates/ci (deploy-api.yml, deploy-static.yml) o uno de .github/workflows. */
export async function workflowText(file: string, data: Partial<typeof SAMPLE> = {}): Promise<string> {
  if (file.startsWith('deploy-')) return renderString(await readFile(path.join(ROOT, 'templates', 'ci', file), 'utf8'), { ...SAMPLE, ...data });
  return readFile(path.join(ROOT, '.github', 'workflows', file), 'utf8');
}

export async function loadWorkflow(file: string, data: Partial<typeof SAMPLE> = {}): Promise<Workflow> {
  return parse(await workflowText(file, data)) as Workflow;
}

export function stepScript(wf: Workflow, job: string, name: string): string {
  const step = wf.jobs[job]?.steps.find((s) => s.name === name);
  if (!step?.run) throw new Error(`no existe el paso "${name}" en el job ${job}`);
  return step.run;
}

/** Bash de verdad: en Windows, el de Git (el `bash` del PATH puede ser el de WSL). */
export const bash: string | undefined = (() => {
  if (process.platform !== 'win32') return 'bash';
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  return [path.join(pf, 'Git', 'bin', 'bash.exe'), path.join(pf, 'Git', 'usr', 'bin', 'bash.exe')].find((p) => existsSync(p));
})();

export const hasCommand = (cmd: string): boolean => {
  if (!bash) return false;
  try {
    execaSync(bash, ['-c', `command -v ${cmd}`]);
    return true;
  } catch {
    return false;
  }
};

/** Ruta para bash: en Windows, C:\\x\\y → /c/x/y (GNU tar confunde `C:` con un host remoto). */
export function bashPath(p: string): string {
  if (process.platform !== 'win32') return p;
  return p.replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`).replaceAll('\\', '/');
}

export interface RunResult {
  code: number;
  out: string;
  outputs: Record<string, string>;
  summary: string;
}

export interface Runner {
  dir: string;
  home: string;
  temp: string;
  bin: string;
  /** Crea un comando falso en el PATH (por ejemplo ssh o jq). */
  fake(name: string, script: string): Promise<void>;
  run(script: string, opts: { cwd: string; env?: Record<string, string> }): Promise<RunResult>;
}

/**
 * Carpeta temporal con HOME, RUNNER_TEMP y un bin/ propio delante del PATH. El PATH se ajusta dentro
 * del script: el bash de Git para Windows antepone sus carpetas al arrancar.
 */
export async function runner(): Promise<Runner> {
  const dir = await mkdtemp(path.join(tmpdir(), 'hangar-wf-'));
  const home = path.join(dir, 'home');
  const temp = path.join(dir, 'runner-temp');
  const bin = path.join(dir, 'bin');
  for (const d of [home, temp, bin]) await mkdir(d, { recursive: true });
  return {
    dir,
    home,
    temp,
    bin,
    async fake(name, script) {
      const file = path.join(bin, name);
      await writeFile(file, script.startsWith('#!') ? script : `#!/usr/bin/env bash\n${script}`);
      await chmod(file, 0o755);
    },
    async run(script, opts) {
      if (!bash) throw new Error('no hay bash');
      const output = path.join(temp, `output-${Date.now()}`);
      const summary = path.join(temp, `summary-${Date.now()}`);
      await writeFile(output, '');
      await writeFile(summary, '');
      const r = await execa(bash, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', `export PATH="$HANGAR_FAKE_BIN:$PATH"\n${script}`], {
        cwd: opts.cwd,
        stdin: 'ignore',
        reject: false,
        all: true,
        env: {
          ...opts.env,
          HOME: bashPath(home),
          RUNNER_TEMP: bashPath(temp),
          GITHUB_OUTPUT: bashPath(output),
          GITHUB_STEP_SUMMARY: bashPath(summary),
          HANGAR_FAKE_BIN: bashPath(bin),
        },
      });
      const outputs = Object.fromEntries(
        (await readFile(output, 'utf8'))
          .split('\n')
          .filter((l) => l.includes('='))
          .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
      );
      return { code: r.exitCode ?? 1, out: String(r.all ?? ''), outputs, summary: await readFile(summary, 'utf8') };
    },
  };
}

/** jq mínimo (`.` y `.campo`, con o sin -r) para sistemas sin jq. Los runners de GitHub traen jq real. */
export const FAKE_JQ = `#!/usr/bin/env node
const args = process.argv.slice(2);
const raw = args.includes('-r');
const filter = args.find((a) => a.startsWith('.')) ?? '.';
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  let v = JSON.parse(input);
  if (filter !== '.') v = v[filter.slice(1)];
  process.stdout.write((raw && typeof v === 'string' ? v : JSON.stringify(v, null, 2)) + '\\n');
});
`;
