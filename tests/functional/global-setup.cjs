const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { isPidAlive, terminatePid } = require('./process-control.cjs');
const { writeTestVersionInfo } = require('../support/version-info-global-setup.cjs');

const rootDir = path.join(process.cwd());
const invocationId = process.env.FUNCTIONAL_INVOCATION_ID || randomUUID();
const stateDir = process.env.FUNCTIONAL_STATE_DIR || path.join(
  rootDir,
  'coverage',
  'service-functional-api',
  'runs',
  invocationId,
);
const stateFilePath = process.env.FUNCTIONAL_SERVER_STATE_FILE || path.join(
  stateDir,
  'server-state.json',
);
const daemonDir = path.join(
  rootDir,
  'coverage',
  'service-functional-api',
  'daemon',
);
const daemonStateFilePath = path.join(daemonDir, 'server-state.json');
const daemonLockDir = path.join(daemonDir, 'startup.lock');
const functionalServerV8CoverageDir =
  process.env.FUNCTIONAL_SERVER_V8_COVERAGE_DIR
  || path.join(rootDir, 'coverage', 'service-functional-api-v8');
const serverEntry = path.join(rootDir, 'tests', 'functional', 'server.ts');
const tsConfigPath = path.join(rootDir, 'tests', 'tsconfig.json');

// How long setup waits for the functional server to become reachable — both the run that
// starts it and a concurrent run waiting on that one's daemon, so the waiter never gives up
// before the starter does. A startup budget, not a performance assertion: the server boots
// under V8 coverage (always on here), which measured ~30 s against ~10 s without (#267), and
// the old 30 s budget left no headroom. A large budget costs only later detection of a server
// that never starts.
const SERVER_STARTUP_BUDGET_MS = 120_000;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isServerReachable(baseUrl) {
  try {
    const response = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(1_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForStateFile(filePath, child, timeoutMs = SERVER_STARTUP_BUDGET_MS) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (raw.trim().length > 0) {
        const parsed = JSON.parse(raw);
        if (
          parsed
          && typeof parsed.baseUrl === 'string'
          && typeof parsed.pid === 'number'
          && await isServerReachable(parsed.baseUrl)
        ) {
          return parsed;
        }
      }
    }

    if (child.exitCode !== null) {
      throw new Error(`Functional server exited early with code ${child.exitCode}`);
    }

    await wait(250);
  }

  // #272 — a server that has not become reachable in the budget is stopped before setup gives up.
  // Left running, it finished booting after jest had exited, was reparented, never installed its
  // watchdog, and was adopted by the next run; jest runs no globalTeardown after a failed setup,
  // so nothing else would ever stop it.
  if (child.exitCode === null && child.pid) {
    await terminatePid(child.pid);
  }
  throw new Error(`Timed out waiting for the functional test server to start (budget ${timeoutMs / 1000} s).`);
}

function readState(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.baseUrl === 'string' && typeof parsed.pid === 'number') {
      return parsed;
    }
  } catch {}

  return null;
}

function removeRunStateDirs() {
  const runsDir = path.join(rootDir, 'coverage', 'service-functional-api', 'runs');
  if (!fs.existsSync(runsDir)) {
    return;
  }

  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    fs.rmSync(path.join(runsDir, entry.name), { recursive: true, force: true });
  }
}

async function waitForDaemonState(timeoutMs = SERVER_STARTUP_BUDGET_MS) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const state = readState(daemonStateFilePath);
    if (
      state?.pid
      && isPidAlive(state.pid)
      && await isServerReachable(state.baseUrl)
    ) {
      return state;
    }
    await wait(250);
  }

  throw new Error(`Timed out waiting for the shared functional test server daemon (budget ${timeoutMs / 1000} s).`);
}

function writeRunState(serverState, runId) {
  fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
  fs.writeFileSync(
    stateFilePath,
    JSON.stringify({
      // pid is the shared daemon's pid (used by teardown to send SIGTERM when
      // no other runs are still active).
      pid: serverState.pid,
      // runnerPid is THIS jest CLI's pid (varies per concurrent run). Probed
      // for liveness by global-teardown's hasActiveRunStateFiles, server.ts's
      // watchdog, and run-service-functional-api.mjs's orphan check — together
      // they distinguish active concurrent runs from stale state files left
      // by crashed runs. Critical for concurrent-fapi safety per
      // pool-master-rop.71.1 (Codex Pass 2 P1 finding 1).
      runnerPid: process.pid,
      port: serverState.port,
      baseUrl: serverState.baseUrl,
      // #442 — the daemon's captured-mail endpoint, read by tests/functional/mail.ts.
      mailInboxUrl: serverState.mailInboxUrl,
      // #1244 — where the suite takes the daemon's over-budget requests: tests/functional/query-budget-check.ts.
      queryBudgetUrl: serverState.queryBudgetUrl,
      // #2039 — where tests pin a mock feed event's state: tests/functional/mock-feed.ts.
      mockFeedUrl: serverState.mockFeedUrl,
      runId,
    }),
  );
}

async function startDaemon(runId) {
  const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', serverEntry], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      AUTO_START_SCHEDULER: 'false',
      FUNCTIONAL_INVOCATION_ID: invocationId,
      FUNCTIONAL_RUN_ID: runId,
      // #272 — read by the server's parent watchdog; see server.ts.
      FUNCTIONAL_SPAWNER_PID: String(process.pid),
      FUNCTIONAL_STATE_DIR: daemonDir,
      FUNCTIONAL_SERVER_STATE_FILE: daemonStateFilePath,
      FUNCTIONAL_SERVER_V8_COVERAGE_DIR: functionalServerV8CoverageDir,
      JWT_SECRET: 'poolmaster-dev-secret-change-in-production',
      // #134 — the spawned server builds the app, so it needs the deployment
      // identity the logger requires. Same reason as JWT_SECRET above.
      POOLMASTER_ENVIRONMENT: process.env.POOLMASTER_ENVIRONMENT || 'test',
      LOG_LEVEL: process.env.LOG_LEVEL || 'warn',
      NODE_V8_COVERAGE: functionalServerV8CoverageDir,
      OPENAPI_EXPORT: 'false',
      // #1181, #3769 — set here, on the server the suites call, so a file run by jest directly gets them too.
      // The public reads (event pages, sport leagues, templates, sports) are not kept: the
      // tests read an event page right after the event write that changes it.
      PUBLIC_READ_CACHE_TTL_MS: process.env.PUBLIC_READ_CACHE_TTL_MS || '0',
      // #3114 — a board whose results moved is computed before it answers: the tests read a board
      // right after the write that changes it, so no earlier board is served while it computes.
      LEADERBOARD_CACHE_MAX_STALE_MS: process.env.LEADERBOARD_CACHE_MAX_STALE_MS || '0',
      // #4095 — a contest's status check is not kept: the tests read it right after the write that changes it.
      CONTEST_STATUS_CACHE_TTL_MS: process.env.CONTEST_STATUS_CACHE_TTL_MS || '0',
      // #847, #2404 — every suite signs in, signs up and asks for password resets from 127.0.0.1, so
      // the limits on those would refuse the shared daemon's later suites. Their profiles are raised,
      // and with them every looser one, since no limit may exceed the one before it (#4468). The
      // refusals are covered in the limit services' unit tests and the request limit integration tests.
      SYSTEM_CONFIG_REQUEST_LIMITS_MACHINE_PER_MINUTE: '10000',
      SYSTEM_CONFIG_REQUEST_LIMITS_OPEN_PER_MINUTE: '10000',
      SYSTEM_CONFIG_REQUEST_LIMITS_MEMBER_PER_MINUTE: '10000',
      SYSTEM_CONFIG_REQUEST_LIMITS_GUARDED_PER_MINUTE: '10000',
      SYSTEM_CONFIG_REQUEST_LIMITS_PER_ADDRESS_PER_MINUTE: '10000',
      SYSTEM_CONFIG_REQUEST_LIMITS_SENSITIVE_PER_MINUTE: '10000',
      SYSTEM_CONFIG_REQUEST_LIMITS_MAIL_TRIGGER_PER_MINUTE: '10000',
      POOLMASTER_DISABLE_AUTO_START: 'true',
      TS_NODE_PROJECT: tsConfigPath,
    },
  });

  child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) {
      process.stderr.write(
        `Functional test server exited unexpectedly with code ${code}${signal ? ` signal ${signal}` : ''}\n`,
      );
    }
  });

  return waitForStateFile(daemonStateFilePath, child);
}

/**
 * #276 — whether a reachable daemon still has an owner: the run that spawned it, or any live run
 * registered against it. Exactly the condition under which the daemon's own watchdog keeps it
 * running, so setup adopts only what the watchdog would keep, instead of racing its 5 s poll.
 *
 * Not an invocation check: concurrent runs are separate invocations (each runner mints its own
 * id), and sharing one daemon across them is the design.
 */
function daemonHasOwner(daemonState) {
  if (typeof daemonState.spawnerPid === 'number' && isPidAlive(daemonState.spawnerPid)) {
    return true;
  }
  const runsDir = path.join(rootDir, 'coverage', 'service-functional-api', 'runs');
  if (!fs.existsSync(runsDir)) {
    return false;
  }
  return fs.readdirSync(runsDir, { withFileTypes: true }).some((entry) => {
    if (!entry.isDirectory()) {
      return false;
    }
    const runState = readRunState(path.join(runsDir, entry.name, 'server-state.json'));
    return runState?.pid === daemonState.pid
      && typeof runState.runnerPid === 'number'
      && isPidAlive(runState.runnerPid);
  });
}

function readRunState(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function ensureSharedServer(runId) {
  const existingState = readState(daemonStateFilePath);
  if (
    existingState?.pid
    && isPidAlive(existingState.pid)
    && await isServerReachable(existingState.baseUrl)
  ) {
    if (daemonHasOwner(existingState)) {
      return existingState;
    }
    // An orphan: its spawner died mid-boot and no run is using it. Adopted, it would serve this
    // whole run — the watchdog keeps a daemon alive while any run is registered — on a server
    // started under another invocation's environment, possibly from older code.
    process.stderr.write(
      `Functional server daemon ${existingState.pid} has no live spawner or run; stopping it instead of adopting it.\n`,
    );
    await terminatePid(existingState.pid);
  }

  fs.rmSync(daemonStateFilePath, { force: true });
  removeRunStateDirs();

  fs.mkdirSync(daemonDir, { recursive: true });

  try {
    fs.mkdirSync(daemonLockDir);
  } catch (error) {
    if (!error || error.code !== 'EEXIST') {
      throw error;
    }
    return waitForDaemonState();
  }

  try {
    return await startDaemon(runId);
  } finally {
    fs.rmSync(daemonLockDir, { recursive: true, force: true });
  }
}

module.exports = async () => {
  // #180 — the spawned server and in-process apps read their version from this file.
  writeTestVersionInfo();
  fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
  if (fs.existsSync(stateFilePath)) {
    fs.rmSync(stateFilePath, { force: true });
  }

  const runId = process.env.FUNCTIONAL_RUN_ID || randomUUID();
  const serverState = await ensureSharedServer(runId);
  writeRunState(serverState, runId);
};
