/**
 * Every background job type has a run-twice test (rules/testing-rules.md §8A *Background Jobs Run
 * Twice*).
 *
 * The runner retries a job whose try failed or was cut off, a sweep queues the same work again, and
 * two writers can queue one job each; docs/BACKGROUND-JOBS.md says why each type's retry is safe.
 * This check holds that claim to a test: for every `BackgroundJobType`, some integration test's
 * title path (its `describe` titles and its own) names the type and carries `[run-twice]`, and that
 * test runs the job a second time against Postgres and asserts nothing more was written or sent.
 *
 * Every type needs its test; there is no list of types allowed to wait (#2825).
 *
 * Usage: `node scripts/check-job-repeat-tests.mjs`.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { readTestTitlePaths } from './check-query-cases.mjs';
import { walkFiles } from './rule-check-utils.mjs';

const ENUMS_FILE = 'packages/shared/domain/enums.ts';
export const RUN_TWICE_TAG = '[run-twice]';

/** The `BackgroundJobType` values declared in `enumsText`. */
export function readJobTypes(enumsText) {
  const body = enumsText.match(/export const BackgroundJobType = \{([\s\S]*?)\n\} as const;|export const BackgroundJobType = \{([\s\S]*?)\n\};/);
  if (!body) throw new Error(`BackgroundJobType not found in ${ENUMS_FILE}`);
  const text = body[1] ?? body[2];
  return [...text.matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*'\1'/gm)].map((match) => match[1]).sort();
}

/** A type counts as tested when a title path names it as a whole word and carries the tag. */
export function hasRunTwiceTest(type, titlePaths) {
  const named = new RegExp(`(^|[^A-Z0-9_])${type}([^A-Z0-9_]|$)`);
  return titlePaths.some((path) => path.includes(RUN_TWICE_TAG) && named.test(path));
}

/** The job types with no run-twice test. */
export function untestedJobTypes({ types, titlePaths }) {
  return types.filter((type) => !hasRunTwiceTest(type, titlePaths));
}

function main() {
  const types = readJobTypes(readFileSync(ENUMS_FILE, 'utf8'));
  const titlePaths = readTestTitlePaths(walkFiles(['tests/integration'], { include: (path) => path.endsWith('.integration.ts') }));
  const untested = untestedJobTypes({ types, titlePaths });
  console.log(`Job run-twice tests: ${types.length - untested.length} of ${types.length} job types.`);
  if (untested.length === 0) return 0;
  console.error(
    `\nJob types with no run-twice test (${untested.length}):\n${untested.map((type) => `  ${type}`).join('\n')}\n` +
    `Add an integration test whose title names the type and carries "${RUN_TWICE_TAG}": run the job, run it again, and assert the second run wrote and sent nothing more (rules/testing-rules.md §8A).`,
  );
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main();
}
