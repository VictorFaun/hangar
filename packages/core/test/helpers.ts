import { mkdtemp, mkdir, rm, writeFile as fsWrite } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeRunner } from '../src/exec';
import { createSys, type Change, type Net, type Sys } from '../src/sys';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface TestEnv {
  root: string;
  sys: Sys;
  runner: FakeRunner;
  logs: string[];
  cleanup(): Promise<void>;
  /** Escribe un archivo relativo a la raíz temporal. */
  put(rel: string, content: string): Promise<string>;
}

export const fakeNet = (overrides: Partial<Net> = {}): Net => ({
  fetch: (async () => new Response('ok', { status: 200 })) as typeof fetch,
  resolveHost: async () => ['203.0.113.10'],
  localAddresses: () => ['203.0.113.10'],
  sendMail: async () => {},
  ...overrides,
});

export async function testEnv(opts: { dryRun?: boolean; now?: Date } = {}): Promise<TestEnv> {
  const root = await mkdtemp(path.join(tmpdir(), 'hangar-test-'));
  const runner = new FakeRunner();
  const logs: string[] = [];
  const sys = createSys({
    root,
    runner,
    dryRun: opts.dryRun ?? false,
    isRoot: false,
    packageDir: REPO_ROOT,
    net: fakeNet(),
    now: () => opts.now ?? new Date(Date.UTC(2026, 11, 13, 18, 30, 5)),
    sleep: async () => {},
    actor: 'tester',
    log: {
      step: (m) => logs.push(`step: ${m}`),
      info: (m) => logs.push(`info: ${m}`),
      warn: (m) => logs.push(`warn: ${m}`),
      debug: () => {},
      change: (c: Change) => logs.push(`change: ${c.action} ${c.target}`),
    },
  });
  const put = async (rel: string, content: string) => {
    const full = path.join(root, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await fsWrite(full, content);
    return full;
  };
  return { root, sys, runner, logs, put, cleanup: () => rm(root, { recursive: true, force: true }) };
}
