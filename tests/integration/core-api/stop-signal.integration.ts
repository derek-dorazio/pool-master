/**
 * #4685: a task told to stop hears it. This starts the real entry point as its own process, as the
 * image does, and sends the signal ECS sends on every deploy. What a job in flight is given while
 * the task stops is `background-job-runner.test.ts`.
 */
import { expect } from '@jest/globals';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { z } from 'zod';
import { setIntegrationFirstRootAdminSignIn } from '../helpers';

const ROOT = path.join(__dirname, '..', '..', '..');
const ENTRY_POINT = path.join(ROOT, 'packages', 'core-api', 'src', 'index.ts');
/** ECS kills a task this long after it asks it to stop. */
const ECS_STOP_TIMEOUT_MS = 30_000;

const logLine = z.object({ action: z.string() });

let task: ChildProcess | undefined;

// The entry point runs outside Jest here, so it loads the shared package as node does: built. Only
// this file needs that, so it builds it (and the contract package with it), as the functional lane does.
beforeAll(() => {
  execFileSync('npm', ['run', '-s', 'build', '--workspace', '@poolmaster/shared'], { cwd: ROOT, stdio: 'inherit' });
}, 120_000);

afterEach(() => {
  task?.kill('SIGKILL');
  task = undefined;
});

/** Starts core-api and resolves once it listens with its job runner started. */
async function startTask() {
  setIntegrationFirstRootAdminSignIn('stop-signal');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: '0',
    JWT_SECRET: 'integration-stop-signal-secret-of-32-or-more',
    POOLMASTER_ENVIRONMENT: 'test',
    APP_BASE_URL: 'http://localhost:5173',
    AUTO_START_SCHEDULER: 'false',
    LOG_LEVEL: 'info',
    TS_NODE_PROJECT: path.join(ROOT, 'tests', 'tsconfig.json'),
  };
  delete env['POOLMASTER_DISABLE_AUTO_START'];
  const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', ENTRY_POINT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] });
  task = child;
  const actions: string[] = [];
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('close', (code, signal) => { resolve({ code, signal }); });
  });
  await new Promise<void>((resolve, reject) => {
    void exited.then(({ code }) => { reject(new Error(`core-api exited with ${String(code)} before it listened`)); });
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith('{')) return;
      const parsed = logLine.safeParse(JSON.parse(line));
      if (!parsed.success) return;
      actions.push(parsed.data.action);
      if (parsed.data.action === 'boot.phases') resolve();
    });
  });
  return { child, actions, exited };
}

describe('A core-api task told to stop (#4685)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('stops its job runner and exits by itself with 0 on %s, before ECS would kill it', async (signal) => {
    const { child, actions, exited } = await startTask();
    expect(actions).toContain('backgroundJobs.runner.start');

    child.kill(signal);
    const ended = await exited;

    expect(ended).toEqual({ code: 0, signal: null });
    // A job another file left due may also finish in between, which is what the stop waits for.
    const stopSteps = ['shutdown.start', 'backgroundJobs.runner.stop', 'shutdown.finished'];
    expect(actions.filter((action) => stopSteps.includes(action))).toEqual(stopSteps);
  }, ECS_STOP_TIMEOUT_MS + 60_000);
});
