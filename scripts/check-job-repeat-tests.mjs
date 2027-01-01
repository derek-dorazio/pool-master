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
 * A type whose definition says one try commits more than once (`commitsMoreThanOnce: true` in
 * `BACKGROUND_JOB_TYPE_DEFINITIONS`, an `InParts` job) can stop with some of its work saved, so it
 * also needs a test whose title path names it and carries `[stopped-halfway]` (#4476): the job is
 * stopped after each commit point, run again, and ends as one clean run does. The types are read
 * from the definitions; there is no list here, and none allowed to wait.
 *
 * Usage: `node scripts/check-job-repeat-tests.mjs`.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { readTestTitlePaths } from './check-query-cases.mjs';
import { walkFiles } from './rule-check-utils.mjs';

const ENUMS_FILE = 'packages/contract/enums.ts';
const DEFINITIONS_FILE = 'packages/shared/domain/static-data/background-job-type-definition.ts';
export const RUN_TWICE_TAG = '[run-twice]';
export const STOPPED_HALFWAY_TAG = '[stopped-halfway]';

/** The `BackgroundJobType` values declared in `enumsText`. */
export function readJobTypes(enumsText) {
  const body = enumsText.match(/export const BackgroundJobType = \{([\s\S]*?)\n\} as const;|export const BackgroundJobType = \{([\s\S]*?)\n\};/);
  if (!body) throw new Error(`BackgroundJobType not found in ${ENUMS_FILE}`);
  const text = body[1] ?? body[2];
  return [...text.matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*'\1'/gm)].map((match) => match[1]).sort();
}

/**
 * The job types whose definition in `definitionsText` says one try commits more than once. Every
 * entry must state the fact as a literal, so a definition this cannot read fails the check rather
 * than passing unread.
 */
export function readTypesCommittingMoreThanOnce(definitionsText) {
  const entries = definitionsText.split(/^  \[BackgroundJobType\./m).slice(1);
  if (entries.length === 0) throw new Error(`No job type definitions found in ${DEFINITIONS_FILE}`);
  return entries.flatMap((entry) => {
    const type = entry.slice(0, entry.indexOf(']'));
    const fact = entry.match(/^    commitsMoreThanOnce: (true|false),$/m);
    if (!fact) throw new Error(`${type}'s definition does not state commitsMoreThanOnce as true or false in ${DEFINITIONS_FILE}`);
    return fact[1] === 'true' ? [type] : [];
  }).sort();
}

/** A type counts as tested when a title path names it as a whole word and carries the tag. */
function hasTaggedTest(type, titlePaths, tag) {
  const named = new RegExp(`(^|[^A-Z0-9_])${type}([^A-Z0-9_]|$)`);
  return titlePaths.some((path) => path.includes(tag) && named.test(path));
}

export function hasRunTwiceTest(type, titlePaths) {
  return hasTaggedTest(type, titlePaths, RUN_TWICE_TAG);
}

/** The job types with no run-twice test. */
export function untestedJobTypes({ types, titlePaths }) {
  return types.filter((type) => !hasRunTwiceTest(type, titlePaths));
}

/** The job types committing more than once with no stopped-halfway test. */
export function typesWithoutStoppedHalfwayTest({ types, titlePaths }) {
  return types.filter((type) => !hasTaggedTest(type, titlePaths, STOPPED_HALFWAY_TAG));
}

function main() {
  const types = readJobTypes(readFileSync(ENUMS_FILE, 'utf8'));
  const titlePaths = readTestTitlePaths(walkFiles(['tests/integration'], { include: (path) => path.endsWith('.integration.ts') }));
  const untested = untestedJobTypes({ types, titlePaths });
  console.log(`Job run-twice tests: ${types.length - untested.length} of ${types.length} job types.`);
  const inParts = readTypesCommittingMoreThanOnce(readFileSync(DEFINITIONS_FILE, 'utf8'));
  const neverStopped = typesWithoutStoppedHalfwayTest({ types: inParts, titlePaths });
  console.log(`Job stopped-halfway tests: ${inParts.length - neverStopped.length} of ${inParts.length} job types that commit more than once.`);
  if (untested.length > 0) {
    console.error(
      `\nJob types with no run-twice test (${untested.length}):\n${untested.map((type) => `  ${type}`).join('\n')}\n` +
      `Add an integration test whose title names the type and carries "${RUN_TWICE_TAG}": run the job, run it again, and assert the second run wrote and sent nothing more (rules/testing-rules.md §8A).`,
    );
  }
  if (neverStopped.length > 0) {
    console.error(
      `\nJob types that commit more than once with no stopped-halfway test (${neverStopped.length}):\n${neverStopped.map((type) => `  ${type}`).join('\n')}\n` +
      `Add an integration test whose title names the type and carries "${STOPPED_HALFWAY_TAG}": stop the job after each part's commit, run it again, and assert it ends as one clean run does (rules/testing-rules.md §8A).`,
    );
  }
  return untested.length > 0 || neverStopped.length > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main();
}
