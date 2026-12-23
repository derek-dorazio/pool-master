// The season suite's shard list for CI's matrix (.github/workflows/season.yml): the fewest shards
// whose slowest one stays within the budget, from each file's measured time in
// tests/support/test-file-durations.json (a new file counts as the median of the known ones). The
// count follows the suite's size, so a new row file needs no workflow change. Each shard then runs
// `jest --shard=i/N`, and the duration sequencer gives it the same split.
//
// CLI: node scripts/season-shards.mjs [--budget-minutes N]  -> prints e.g. [1,2,3,4,5]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { shardCountWithin, readDurations } = require('../tests/support/duration-sequencer.cjs');

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// About as long as the slowest functional shard's tests, so the season jobs don't lengthen a run.
export const DEFAULT_BUDGET_MINUTES = 12;

export function seasonFiles(dir = path.join(rootDir, 'tests/season')) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.season.ts'))
    .sort()
    .map((name) => `tests/season/${name}`);
}

export function seasonShards(files, seconds, budgetMinutes = DEFAULT_BUDGET_MINUTES) {
  const count = shardCountWithin(files, seconds, budgetMinutes * 60);
  return Array.from({ length: count }, (_, i) => i + 1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--budget-minutes');
  const budget = at === -1 ? DEFAULT_BUDGET_MINUTES : Number(process.argv[at + 1]);
  process.stdout.write(`${JSON.stringify(seasonShards(seasonFiles(), readDurations(), budget))}\n`);
}
