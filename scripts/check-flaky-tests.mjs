/**
 * Every known flaky test is a tracked defect (rules/testing-rules.md §1C *Known flaky tests are
 * tracked, never skipped*).
 *
 * A test that fails now and then used to get one re-run, go green and be forgotten.
 * `tests/flaky-tests.json` lists each one instead, with the open ticket that fixes it, the day it
 * was first seen, the day it is to be fixed by, and what is known of its cause. The list changes
 * nothing about how a test runs: nothing in the test runners reads it, so a listed test keeps
 * running, and failing, as before.
 *
 * This check holds the list to that:
 * - each entry names a test file that exists, and a test title written in that file;
 * - each entry has a whole-number ticket, a `firstSeen` and a `fixBy` date, `fixBy` not before
 *   `firstSeen`, and a cause;
 * - no test is listed twice;
 * - (full run) each ticket is an OPEN issue, and no entry is past its `fixBy` date.
 *
 * The full run reads GitHub and the calendar, so it runs in the daily workflow
 * (`.github/workflows/flaky-tests.yml`), not on pull requests: a date passing never blocks an
 * unrelated PR. `--structure-only` runs the first three on their own, with no network and no
 * date, and is part of `npm run rules:check`, so a PR that renames or deletes a listed test
 * updates the list with it.
 *
 * Usage:
 *   node scripts/check-flaky-tests.mjs --structure-only
 *   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/check-flaky-tests.mjs [--today YYYY-MM-DD]
 */
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

export const FLAKY_TESTS_FILE = 'tests/flaky-tests.json';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Every string a test file writes literally (its quoted strings and plain template strings), as their values. */
export function literalStrings(text) {
  const strings = new Set();
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) strings.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return strings;
}

function isDate(value) {
  return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/**
 * The list's problems that need no network and no calendar. `readTestFile(path)` answers the
 * file's text, or null when there is no such file.
 */
export function findStructureProblems(list, readTestFile) {
  const problems = [];
  if (!list || !Array.isArray(list.tests)) return [`${FLAKY_TESTS_FILE} has no "tests" list`];
  const seen = new Set();
  list.tests.forEach((entry, index) => {
    const at = `entry ${String(index + 1)} (${entry?.file ?? '?'}: "${entry?.test ?? '?'}")`;
    if (typeof entry?.file !== 'string' || typeof entry?.test !== 'string' || entry.test.trim() === '') {
      problems.push(`${at} needs a "file" and a "test" title`);
      return;
    }
    const key = `${entry.file}\u0000${entry.test}`;
    if (seen.has(key)) problems.push(`${at} is listed twice`);
    seen.add(key);
    const text = readTestFile(entry.file);
    if (text === null) problems.push(`${at} names a test file that does not exist`);
    else if (!literalStrings(text).has(entry.test)) problems.push(`${at} names a test title not written in ${entry.file}`);
    if (!Number.isInteger(entry.ticket) || entry.ticket <= 0) problems.push(`${at} needs its ticket's issue number`);
    if (!isDate(entry.firstSeen)) problems.push(`${at} needs "firstSeen" as YYYY-MM-DD`);
    if (!isDate(entry.fixBy)) problems.push(`${at} needs "fixBy" as YYYY-MM-DD`);
    else if (isDate(entry.firstSeen) && entry.fixBy < entry.firstSeen) problems.push(`${at} is to be fixed by ${entry.fixBy}, before it was first seen`);
    if (typeof entry.cause !== 'string' || entry.cause.trim() === '') problems.push(`${at} needs a "cause": what is known so far`);
  });
  return problems;
}

/**
 * The problems that need the tracker and the calendar: a ticket that is not an open issue, and an
 * entry past its fix-by date. `issueState(number)` answers 'open', 'closed', or null when no such
 * issue exists (a pull request's number counts as none).
 */
export async function findTrackingProblems(list, { today, issueState }) {
  const problems = [];
  for (const entry of list.tests) {
    const at = `${entry.file}: "${entry.test}"`;
    const state = await issueState(entry.ticket);
    if (state === null) problems.push(`${at} names #${String(entry.ticket)}, which is not an issue`);
    else if (state !== 'open') problems.push(`${at} names #${String(entry.ticket)}, which is closed: a fixed test's entry goes with its fix, and a test still flaky needs an open ticket`);
    if (entry.fixBy < today) problems.push(`${at} is OVERDUE: to be fixed by ${entry.fixBy} under #${String(entry.ticket)}`);
  }
  return problems;
}

/** An issue's state from the GitHub REST API. */
export function githubIssueState({ token, repository, fetchImpl = fetch }) {
  return async (number) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/issues/${String(number)}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub answered ${String(response.status)} for issue #${String(number)}`);
    const issue = await response.json();
    if (issue.pull_request) return null;
    return issue.state;
  };
}

function readTestFileFromDisk(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

async function main(argv) {
  const list = JSON.parse(readFileSync(FLAKY_TESTS_FILE, 'utf8'));
  const problems = findStructureProblems(list, readTestFileFromDisk);
  if (!argv.includes('--structure-only') && problems.length === 0) {
    const token = process.env.GITHUB_TOKEN;
    const repository = process.env.GITHUB_REPOSITORY;
    if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required (or pass --structure-only).');
    const todayAt = argv.indexOf('--today');
    const today = todayAt >= 0 ? argv[todayAt + 1] : new Date().toISOString().slice(0, 10);
    if (!isDate(today)) throw new Error(`--today needs a date as YYYY-MM-DD, got ${String(today)}`);
    problems.push(...await findTrackingProblems(list, { today, issueState: githubIssueState({ token, repository }) }));
  }
  if (problems.length > 0) {
    console.error(`Known flaky tests (${FLAKY_TESTS_FILE}, rules/testing-rules.md §1C *Known flaky tests are tracked, never skipped*):`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Known flaky tests: ${String(list.tests.length)} listed, each with its ticket and fix-by date.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
