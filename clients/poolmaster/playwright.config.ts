import { defineConfig, devices } from '@playwright/test';

const browserChannel = process.env.POOLMASTER_E2E_BROWSER_CHANNEL;
const device = { ...devices['Desktop Chrome'], ...(browserChannel ? { channel: browserChannel } : {}) };
/** A spec that moves the loaded world forward: it starts or plays a loaded event's games. */
const MOVES_WORLD = /.*\.moves-world\.e2e\.ts/;
/**
 * A deploy-gate spec (#3951, `rules/testing-rules.md` §6): it proves a deployed site boots and its
 * root admin can sign in, writes no domain data and assumes no test set. The run against QA runs
 * only this project.
 */
const DEPLOY_GATE = /.*\.deploy-gate\.e2e\.ts/;

export default defineConfig({
  testDir: './e2e',
  // #278 — scrubs credentials and session tokens out of traces and other output before the
  // HTML reporter copies them, so tracing can stay on against deployed environments.
  globalTeardown: './e2e/redact-artifacts.ts',
  // pool-master-303: no shared mutable fixtures left to race over (phase 1
  // of the deleted plans/130 removed them) — safe to parallelize.
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // Real-network/real-browser e2e gets one retry in CI, matching
  // Playwright's own guidance — a transient blip no longer fails the whole
  // job outright.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : [['list']],
  use: {
    baseURL: process.env.POOLMASTER_E2E_BASE_URL ?? 'https://qa.ultimateofficepoolmanager.com',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  // Two phases over the one loaded world (rules/testing-rules.md §6 *Two phases over the loaded
  // world*): every spec that only adds its own rows runs first, in parallel; a spec that moves a
  // loaded event or Game forward is named `*.moves-world.e2e.ts` and runs after them, one at a time
  // in file order, and only when they pass. The job is not sharded, so a project dependency orders them.
  projects: [
    {
      // The deploy gate: no dependencies, so `--project deploy-gate` runs these files and nothing else.
      name: 'deploy-gate',
      testMatch: DEPLOY_GATE,
      use: device,
    },
    {
      name: 'chromium',
      testMatch: /.*\.e2e\.ts/,
      testIgnore: [MOVES_WORLD, DEPLOY_GATE],
      use: device,
    },
    {
      name: 'moves-world',
      testMatch: MOVES_WORLD,
      dependencies: ['deploy-gate', 'chromium'],
      // No retry (#3813): a retry starts on the world its first attempt moved, which it refuses, so
      // it could never pass and would only hide whether the first failure was the screen's.
      retries: 0,
      fullyParallel: false,
      workers: 1,
      use: device,
    },
  ],
});
