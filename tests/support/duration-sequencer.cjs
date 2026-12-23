// #2441 -- splits the integration and functional suites across CI's shards by how long each
// test file takes, not by file count. Jest's own `--shard` sorts files by a hash of their path
// and cuts the list into equal counts, so one shard can draw several slow files: on 2026-12-03
// the integration shards ran 21.9 / 21.9 / 14.2 / 16.6 min of tests.
//
// The seconds come from tests/support/test-file-durations.json, measured from recent green CI
// runs on main by scripts/update-test-durations.mjs. A file the list does not name yet (a new
// one) counts as the median of the files it does, so it still lands somewhere sensible.
//
// Every shard computes the same plan from the same file list, so each file runs in exactly one
// shard. Order within a shard is Jest's default.
const path = require('node:path');
const DefaultSequencer = require('@jest/test-sequencer').default;

const DURATIONS_FILE = path.join(__dirname, 'test-file-durations.json');
const FALLBACK_SECONDS = 10;

function median(values) {
  if (values.length === 0) return FALLBACK_SECONDS;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Greedy longest-first packing: each file, slowest first, goes to the shard with the least time
 * so far (the lowest index on a tie). Ties between files break on path, so the plan depends
 * only on the file list and the durations.
 *
 * @param {string[]} files repo-relative, forward-slash paths
 * @param {Record<string, number>} seconds known seconds per path
 * @param {number} shardCount
 * @returns {{ files: string[], seconds: number }[]} one entry per shard, in shard order
 */
function planShards(files, seconds, shardCount) {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error(`shardCount must be a positive integer, got ${shardCount}`);
  }
  const fallback = median(files.filter((f) => f in seconds).map((f) => seconds[f]));
  const weighted = [...new Set(files)]
    .map((file) => ({ file, s: file in seconds ? seconds[file] : fallback }))
    .sort((a, b) => b.s - a.s || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const shards = Array.from({ length: shardCount }, () => ({ files: [], seconds: 0 }));
  for (const { file, s } of weighted) {
    let target = shards[0];
    for (const shard of shards) if (shard.seconds < target.seconds) target = shard;
    target.files.push(file);
    target.seconds += s;
  }
  return shards;
}

/**
 * The fewest shards whose slowest one stays within `budgetSeconds` of tests, for a suite whose
 * shard count follows its size (the season suite). One file longer than the budget gets a shard
 * of its own, so the count never exceeds the file count.
 *
 * @param {string[]} files repo-relative, forward-slash paths
 * @param {Record<string, number>} seconds known seconds per path
 * @param {number} budgetSeconds
 * @returns {number}
 */
function shardCountWithin(files, seconds, budgetSeconds) {
  const unique = [...new Set(files)];
  if (unique.length === 0) return 1;
  for (let count = 1; count < unique.length; count += 1) {
    const plan = planShards(unique, seconds, count);
    if (Math.max(...plan.map((shard) => shard.seconds)) <= budgetSeconds) return count;
  }
  return unique.length;
}

function readDurations(file = DURATIONS_FILE) {
  return require(file).seconds;
}

function relativePath(test) {
  return path.relative(test.context.config.rootDir, test.path).split(path.sep).join('/');
}

class DurationSequencer extends DefaultSequencer {
  shard(tests, { shardIndex, shardCount }) {
    const byPath = new Map(tests.map((test) => [relativePath(test), test]));
    const plan = planShards([...byPath.keys()], readDurations(), shardCount);
    return plan[shardIndex - 1].files.map((file) => byPath.get(file));
  }
}

module.exports = DurationSequencer;
module.exports.planShards = planShards;
module.exports.median = median;
module.exports.shardCountWithin = shardCountWithin;
module.exports.readDurations = readDurations;
