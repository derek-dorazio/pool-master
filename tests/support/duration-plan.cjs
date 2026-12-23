// #2441 -- the shard plan behind tests/support/duration-sequencer.cjs, with no dependency, so a
// CI step can read it before `npm ci` (scripts/season-shards.mjs plans the season suite's matrix).
// What the plan does and why is in the sequencer's header.
const path = require('node:path');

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

module.exports = { planShards, median, shardCountWithin, readDurations };
