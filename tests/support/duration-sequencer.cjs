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
const { planShards, median, shardCountWithin, readDurations } = require('./duration-plan.cjs');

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
