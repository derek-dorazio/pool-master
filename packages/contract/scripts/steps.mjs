/**
 * Running one step of a `generate` task with a time limit. Each step normally takes seconds. The
 * limit turns a hung step into a fast failure that names it, instead of a silent wait for the
 * job's own timeout. On 2026-10-18 the hey-api CLI printed "Done!" and then never exited, twice,
 * so client generation runs in the task's own process, under `withTimeout`.
 */
import { spawnSync } from 'node:child_process';

export const STEP_TIMEOUT_MS = 120_000;

function seconds(ms) {
  return `${ms / 1000}s`;
}

export function runStep(command, args, { cwd = process.cwd(), env = {}, timeoutMs = STEP_TIMEOUT_MS } = {}) {
  const label = `${command} ${args.join(' ')}`;
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });

  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(`${label} did not finish within ${seconds(timeoutMs)} and was stopped`);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${label} failed with exit code ${result.status ?? `unknown (signal ${result.signal})`}`,
    );
  }
}

// hey-api rejects with a JobError whose own message is empty; the cause is on originalError.error.
export function errorMessage(error) {
  const cause = error?.originalError?.error ?? error;
  return cause instanceof Error ? cause.message : String(cause);
}

export function withTimeout(promise, timeoutMs, label) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const pending = process.getActiveResourcesInfo().join(', ') || 'none';
      reject(
        new Error(`${label} did not finish within ${seconds(timeoutMs)} (pending: ${pending})`),
      );
    }, timeoutMs);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
