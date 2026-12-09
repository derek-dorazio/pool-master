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
 * `scripts/job-repeat-baseline.json` lists the types with no such test when the check began; it
 * only shrinks.
 *
 * Usage: `node scripts/check-job-repeat-tests.mjs` (`--write-baseline` at setup only).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { readTestTitlePaths } from './check-query-cases.mjs';
import { walkFiles } from './rule-check-utils.mjs';

export const JOB_REPEAT_BASELINE_FILE = 'scripts/job-repeat-baseline.json';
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

/** Findings: `{ untested, nowTested, gone }`. */
export function checkJobRepeatTests({ types, titlePaths, baseline }) {
  const untested = types.filter((type) => !hasRunTwiceTest(type, titlePaths));
  return {
    untested,
    untestedNew: untested.filter((type) => !(type in baseline)),
    nowTested: Object.keys(baseline).filter((type) => types.includes(type) && !untested.includes(type)),
    gone: Object.keys(baseline).filter((type) => !types.includes(type)),
  };
}

function main(argv) {
  const types = readJobTypes(readFileSync(ENUMS_FILE, 'utf8'));
  const titlePaths = readTestTitlePaths(walkFiles(['tests/integration'], { include: (path) => path.endsWith('.integration.ts') }));
  const baseline = existsSync(JOB_REPEAT_BASELINE_FILE) ? JSON.parse(readFileSync(JOB_REPEAT_BASELINE_FILE, 'utf8')) : {};
  const result = checkJobRepeatTests({ types, titlePaths, baseline });
  if (argv.includes('--write-baseline')) {
    const next = Object.fromEntries(result.untested.map((type) => [type, baseline[type] ?? 'no run-twice test when the check began']));
    writeFileSync(JOB_REPEAT_BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Wrote ${result.untested.length} job types to ${JOB_REPEAT_BASELINE_FILE}.`);
    return 0;
  }
  console.log(`Job run-twice tests: ${types.length - result.untested.length} of ${types.length} job types; ${Object.keys(baseline).length} in ${JOB_REPEAT_BASELINE_FILE}.`);
  let failed = false;
  const report = (title, lines, advice) => {
    if (lines.length === 0) return;
    failed = true;
    console.error(`\n${title} (${lines.length}):\n${lines.map((line) => `  ${line}`).join('\n')}\n${advice}`);
  };
  report(
    'Job types with no run-twice test',
    result.untestedNew,
    `Add an integration test whose title names the type and carries "${RUN_TWICE_TAG}": run the job, run it again, and assert the second run wrote and sent nothing more (rules/testing-rules.md §8A).`,
  );
  report('Baseline entries that now have their test', result.nowTested, `Remove them from ${JOB_REPEAT_BASELINE_FILE}.`);
  report('Baseline entries that are no longer job types', result.gone, `Remove them from ${JOB_REPEAT_BASELINE_FILE}.`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
