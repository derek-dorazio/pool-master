import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../packages/core-api/src/index';
import { buildApp as buildMockContestFeedProvider } from '../../packages/mock-contest-feed-provider/src/app';
import { buildProviderAdapters } from '../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import { MockContestFeedAdapter, servePinControls, type MockFeedEventState } from '../support/mock-contest-feed-provider';
import {
  startMailInboxServer,
  startSmtpSinkServer,
  type MailInboxServer,
  type SmtpSinkServer,
} from '../support/smtp-sink';
import { FUNCTIONAL_APP_BASE_URL } from './state';
import { startQueryBudgetRecorder, type QueryBudgetRecorder } from '../support/query-budget';
import { REQUEST_QUERY_BUDGET } from '../../packages/core-api/src/core/request-query-usage';
import { codeOf } from '../support/narrow';
import { z } from 'zod';
import { setFirstRootAdminSignIn } from '../support/first-root-admin-sign-in';

const stateFilePathEnv = process.env.FUNCTIONAL_SERVER_STATE_FILE;
const runId = process.env.FUNCTIONAL_RUN_ID ?? 'functional-run';

if (!stateFilePathEnv) {
  throw new Error('FUNCTIONAL_SERVER_STATE_FILE is required');
}

// Re-bound so the narrowing survives into the closures below; a module-level
// `const` guard does not narrow inside function bodies.
const stateFilePath: string = stateFilePathEnv;

let smtpSink: SmtpSinkServer | undefined;
let mailInbox: MailInboxServer | undefined;
let queryBudgetRecorder: QueryBudgetRecorder | undefined;
// pool-master-cs8 — the FAPI daemon runs the mock contest feed and registers a test-code fake
// provider over it (#2039), so a sync the API queues reaches a provider end to end through the
// generated SDK. It is registered
// for GOLF but only ever touched by requests that explicitly hit the provider/sync surface, so it
// is inert for every other functional test.
let mockContestFeedProvider: FastifyInstance | undefined;
// The event states tests pin through the mock feed's pin route, read by the fake provider.
const pinnedMockFeedStates = new Map<string, MockFeedEventState>();

async function startMockContestFeedProviderForDaemon(): Promise<string> {
  const provider = buildMockContestFeedProvider();
  servePinControls(provider, pinnedMockFeedStates);
  await provider.listen({ host: '127.0.0.1', port: 0 });
  const address = provider.server.address();
  if (!address || typeof address === 'string') {
    await provider.close();
    throw new Error('Mock contest feed provider failed to bind to a TCP port');
  }
  mockContestFeedProvider = provider;
  return `http://127.0.0.1:${address.port}`;
}

// Daemon's state file lives at `<coverage>/service-functional-api/daemon/server-state.json`.
// Per-run state files live at `<coverage>/service-functional-api/runs/<id>/server-state.json`.
// The runs root is `daemon/..` + `runs`.
const runsRoot = path.join(path.dirname(stateFilePath), '..', 'runs');

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return codeOf(err) !== 'ESRCH';
  }
}

/**
 * Returns true if at least one per-run state file points at a still-alive
 * jest runner PID. Stale entries (runner already exited) are cleaned up
 * in-place. Used by the parent watchdog to decide whether self-shutdown is
 * safe under the shared-daemon design (multiple concurrent fapi runs may
 * share a single daemon; killing it on the spawning runner's exit would
 * destroy other runs mid-flight).
 */
function activeRunsExist(): boolean {
  if (!fsSync.existsSync(runsRoot)) {
    return false;
  }
  let found = false;
  for (const entry of fsSync.readdirSync(runsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sf = path.join(runsRoot, entry.name, 'server-state.json');
    if (!fsSync.existsSync(sf)) continue;
    try {
      const state = z.object({ runnerPid: z.number().optional() }).parse(JSON.parse(fsSync.readFileSync(sf, 'utf8')));
      if (typeof state.runnerPid === 'number' && isPidAlive(state.runnerPid)) {
        found = true;
        // Keep iterating so stale neighbours still get cleaned.
        continue;
      }
    } catch {
      // Malformed file — treat as stale below.
    }
    // Stale entry — remove it so a future check doesn't keep reviving the daemon.
    fsSync.rmSync(path.join(runsRoot, entry.name), { recursive: true, force: true });
  }
  return found;
}

/**
 * Shows the recorder every request's query count (#1244): one over its route's limit (the declared
 * `queryCeiling`, else the budget, #3830) is a violation the suite takes after every test
 * (tests/functional/query-budget-check.ts), and each declared ceiling, for the full run's check.
 * Observed on send, before the test sees its response, so the check after the test always finds it.
 */
function observeQueryBudget(app: FastifyInstance, recorder: QueryBudgetRecorder): void {
  // Each route's declared ceiling (#3830), so the run can fail on one its route never needed.
  app.addHook('onRoute', (route) => {
    const ceiling = route.queryCeiling;
    if (ceiling === undefined) return;
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
      recorder.declare(`${method} ${route.url}`, ceiling.statements);
    }
  });
  app.addHook('onSend', (request, _reply, payload, done) => {
    const usage = request.queryUsage;
    recorder.observe(`${request.method} ${request.routeOptions.url ?? request.url}`, usage?.queryCount ?? 0, usage?.limit ?? REQUEST_QUERY_BUDGET);
    done(null, payload);
  });
}

async function writeState(port: number, mailInboxUrl: string, queryBudgetUrl: string, mockFeedUrl: string): Promise<void> {
  await fs.mkdir(path.dirname(stateFilePath), { recursive: true });
  await fs.writeFile(
    stateFilePath,
    JSON.stringify({
      pid: process.pid,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      runId,
      // #442 — where tests read the emails the server sent; see tests/functional/mail.ts.
      mailInboxUrl,
      // #1244 — read by tests/functional/query-budget-check.ts.
      queryBudgetUrl,
      // #2039 — where tests pin a mock feed event's state; see tests/functional/mock-feed.ts.
      mockFeedUrl,
      // #276 — read by global-setup, which adopts this daemon only while its spawner or a run using
      // it is alive: the condition under which the watchdog below keeps it running.
      spawnerPid,
    }),
  );
}

// #272 — the spawner's pid, handed over by global-setup when it spawns this process, so it does not
// depend on when it is read. Read as `process.ppid` after `listen()`, as it was, a server whose
// spawner died mid-boot (setup timed out, Ctrl-C, a crash) saw 1 — it had been reparented —
// skipped the watchdog below, and ran until killed by hand, adoptable by every later run.
const spawnerPid = Number(process.env.FUNCTIONAL_SPAWNER_PID) || process.ppid;

async function main(): Promise<void> {
  smtpSink = await startSmtpSinkServer();
  mailInbox = await startMailInboxServer(smtpSink);
  queryBudgetRecorder = await startQueryBudgetRecorder();
  process.env.EMAIL_PROVIDER = 'smtp';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpSink.port);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_FROM = 'noreply@functional.test';
  delete process.env.SMTP_USERNAME;
  delete process.env.SMTP_PASSWORD;
  // Fixed, so tests can assert the exact links in email bodies.
  process.env.APP_BASE_URL = FUNCTIONAL_APP_BASE_URL;
  // The API refuses to start on a platform with no root admin unless given the first one to make
  // (#3293); the suite's own root admins are made by each test, so this one only lets it start.
  setFirstRootAdminSignIn('functional', '@functional.test');

  // The fake serves golf first, ahead of any provider the Provider rows build (#2039).
  const mockProviderBaseUrl = await startMockContestFeedProviderForDaemon();
  const app = buildApp({
    // The fake answers as BALLDONTLIE (#2040), so it stands in for the adapter that row would build.
    buildSportDataProviders: (documents, settings, logger) => {
      const fake = new MockContestFeedAdapter(mockProviderBaseUrl, pinnedMockFeedStates);
      return [fake, ...buildProviderAdapters(documents, settings, logger).filter((provider) => provider.providerCode !== fake.providerCode)];
    },
  });
  observeQueryBudget(app, queryBudgetRecorder);

  await app.ready();
  await app.listen({ host: '127.0.0.1', port: 0 });

  const address = app.server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Functional server failed to bind to a TCP port');
  }

  await writeState(address.port, mailInbox.url, queryBudgetRecorder.url, mockProviderBaseUrl);

  // Idempotent shutdown — multiple triggers (SIGTERM + watchdog) can fire concurrently
  // when the parent dies abruptly mid-shutdown. Without the guard, app.close() would be
  // called twice, which can deadlock or surface confusing teardown errors. See
  // pool-master-rop.71.1.
  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await app.close();
    } finally {
      await mockContestFeedProvider?.close().catch(() => undefined);
      await mailInbox?.close().catch(() => undefined);
      await queryBudgetRecorder?.close().catch(() => undefined);
      await smtpSink?.close().catch(() => undefined);
      process.exit(0);
    }
  };

  process.once('SIGTERM', () => {
    void shutdown();
  });
  process.once('SIGINT', () => {
    void shutdown();
  });

  // Parent watchdog (pool-master-rop.71.1) — concurrent-safe:
  //
  // Belt-and-suspenders for jest's globalTeardown not always running. Failure modes
  // that caused 14 daemon servers to accumulate as zombies during 2026-05-04 work:
  //
  //   1. fapi run killed mid-flight (concurrent `pkill` from sibling agent harness,
  //      terminal closed) — globalTeardown never executed; daemon orphaned.
  //   2. globalTeardown's `hasActiveRunStateFiles()` returned true due to stale state
  //      files from previously-crashed runs, bailing without sending SIGTERM even
  //      though no run was actually still active.
  //   3. jest --forceExit cut globalTeardown's async work short before its SIGTERM
  //      polling completed.
  //
  // The daemon's parent (the jest CLI that originally spawned it via global-setup.cjs)
  // eventually dies in each case. The watchdog polls that parent PID and shuts down
  // when it goes away — BUT NOT IF other concurrent runs are still using this shared
  // daemon. The fapi harness intentionally shares one daemon across N concurrent jest
  // runs; killing it on the original spawner's exit would destroy any sibling run
  // mid-flight. The activeRunsExist() check above gates the shutdown on per-run state
  // file liveness (each run writes its own runnerPid; stale entries get cleaned).
  //
  // Polling interval is 5 s — leak duration is bounded.
  const parentPid = spawnerPid;
  if (parentPid && parentPid > 1) {
    const watchdog = setInterval(() => {
      try {
        process.kill(parentPid, 0); // signal 0 = existence check only
      } catch (error) {
        if (codeOf(error) === 'ESRCH') {
          // Spawning parent gone. Are other concurrent runs still using us?
          if (activeRunsExist()) {
            // Yes — keep running. The other runs' teardowns will eventually take
            // over the shutdown path once they finish. Stale entries get cleaned
            // by activeRunsExist() so they don't keep us alive forever.
            return;
          }
          clearInterval(watchdog);
          void shutdown();
        }
      }
    }, 5_000);
    watchdog.unref(); // don't block process exit on the timer itself
  }
}

main().catch(async (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  await mockContestFeedProvider?.close().catch(() => undefined);
  await mailInbox?.close().catch(() => undefined);
  await queryBudgetRecorder?.close().catch(() => undefined);
  await smtpSink?.close().catch(() => undefined);
  if (stateFilePath) {
    await fs.rm(stateFilePath, { force: true }).catch(() => undefined);
  }
  process.exit(1);
});
