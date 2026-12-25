const fs = require('node:fs');
const path = require('node:path');
const { isPidAlive, terminatePid } = require('./process-control.cjs');

const rootDir = path.join(process.cwd());
const invocationId = process.env.FUNCTIONAL_INVOCATION_ID;
const coverageRoot = path.join(
  rootDir,
  'coverage',
  'service-functional-api',
);
const stateDir = process.env.FUNCTIONAL_STATE_DIR || (
  invocationId
    ? path.join(coverageRoot, 'runs', invocationId)
    : coverageRoot
);
const stateFilePath = process.env.FUNCTIONAL_SERVER_STATE_FILE || path.join(
  stateDir,
  'server-state.json',
);
const runsDir = path.join(coverageRoot, 'runs');
const daemonDir = path.join(coverageRoot, 'daemon');
const daemonStateFilePath = path.join(daemonDir, 'server-state.json');

// #272 — this took no parameter and always read the run's own state file, which teardown deletes
// first, so `readState(daemonStateFilePath)` was always null and the daemon was never stopped here:
// only the server's parent watchdog ever stopped it.
function readState(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function hasActiveRunStateFiles() {
  if (!fs.existsSync(runsDir)) {
    return false;
  }

  // Per pool-master-rop.71.1: a state file's mere existence is not proof of an
  // active run — crashed runs leave stale files that previously caused this
  // function to keep the shared daemon alive even though no run was using it.
  // Liveness is determined by probing the runnerPid embedded in each state
  // file (the jest CLI pid, varies per run). Stale entries are removed in-place
  // so future checks do not keep reviving the daemon either.
  let active = false;
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const stateFile = path.join(runsDir, entry.name, 'server-state.json');
    if (!fs.existsSync(stateFile)) continue;
    let runnerPid = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (typeof parsed?.runnerPid === 'number') runnerPid = parsed.runnerPid;
    } catch {
      // Malformed file — treat as stale below.
    }
    if (runnerPid && isPidAlive(runnerPid)) {
      active = true;
      // Keep iterating so stale neighbours still get cleaned.
      continue;
    }
    fs.rmSync(path.join(runsDir, entry.name), { recursive: true, force: true });
  }
  return active;
}

/**
 * #3830 — the declared query ceilings no request of their route went over the budget for, as an
 * Error, when this run called every functional test: unsharded, and with no file or name filter. A
 * filtered run sees only part of the routes, so a ceiling it saw unneeded may be needed in the part
 * it skipped, and it checks nothing. A shard of an unfiltered run writes its recorder's answer to
 * QUERY_CEILING_SHARD_DIR, where CI sets it, and the aggregate job fails on a ceiling no shard
 * needed; with no folder set, a shard checks nothing.
 */
async function unneededQueryCeilings(globalConfig) {
  const unfiltered = globalConfig.nonFlagArgs.length === 0 && !globalConfig.testNamePattern;
  const shardFolder = process.env.QUERY_CEILING_SHARD_DIR;
  const queryBudgetUrl = readState(stateFilePath)?.queryBudgetUrl;
  if (!unfiltered || !queryBudgetUrl || (globalConfig.shard && !shardFolder)) {
    return null;
  }
  const response = await fetch(`${queryBudgetUrl}/unneeded`);
  if (!response.ok) {
    return new Error(`Query budget recorder returned ${response.status}`);
  }
  const answer = await response.json();
  if (globalConfig.shard) {
    // One shard of the run: its answer, with the run's shard count, goes to the folder the
    // aggregate CI job checks every shard's from (tests/functional/query-ceiling-shards.ts).
    fs.mkdirSync(shardFolder, { recursive: true });
    fs.writeFileSync(path.join(shardFolder, `shard-${globalConfig.shard.shardIndex}.json`), JSON.stringify({ ...answer, shardCount: globalConfig.shard.shardCount }));
    return null;
  }
  return answer.unneeded.length > 0 ? new Error(answer.message) : null;
}

module.exports = async (globalConfig) => {
  // Read before the run's state file goes, and thrown after the daemon is dealt with.
  const unneededCeilings = await unneededQueryCeilings(globalConfig);
  await stopServer();
  if (unneededCeilings) {
    throw unneededCeilings;
  }
};

async function stopServer() {
  if (fs.existsSync(stateFilePath)) {
    fs.rmSync(stateFilePath, { force: true });
  }

  if (process.env.FUNCTIONAL_STATE_DIR && fs.existsSync(stateDir)) {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }

  if (hasActiveRunStateFiles()) {
    return;
  }

  const daemonState = readState(daemonStateFilePath);
  if (daemonState?.pid) {
    await terminatePid(daemonState.pid);
  }

  if (fs.existsSync(daemonStateFilePath)) {
    fs.rmSync(daemonStateFilePath, { force: true });
  }

  if (fs.existsSync(daemonDir)) {
    fs.rmSync(daemonDir, { recursive: true, force: true });
  }
}
