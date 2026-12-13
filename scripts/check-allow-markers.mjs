/**
 * An allow marker sits only where something reads it (#3123), and one that waits on other work
 * names its ticket (#3124). rules/workflow-rules.md §3 *Allow markers*.
 *
 * A `// poolmaster-allow-<rule>: <reason>` comment excuses one finding of the rule or check that
 * reads that word. Where the rule does not run, the comment excuses nothing and says nothing true:
 * at main 71a2ca2 the tests held 173 `query-in-loop`, `position` and `list-lookup` markers, though
 * those rules run on production source only, and nothing could tell a new one from an old one.
 *
 * This check reads every source file git tracks (the lint rules' and checks' own source and tests
 * left out, since they spell the words to test them) and, for each marker comment:
 * - takes the marker word's owner from the owner itself: an ESLint rule of the local plugin that
 *   declares `meta.allowMarker`, or a check script that exports `ALLOW_MARKER` and
 *   `readsMarkersIn(path)`;
 * - for a rule, asks ESLint's resolved config for that file (`calculateConfigForFile`) whether the
 *   rule is on there; for a script, asks the script whether it reads the file;
 * - reports the file and line when it is not, and when no rule or script owns the word.
 * A marker word with its colon that does not start its comment (a doc-block line, or after other
 * words) is reported too: no rule reads it there, so it would excuse nothing in silence.
 *
 * A marker that waits on other work, not a lasting reason, names that work's open ticket in the one
 * form `<reason> (waits on #<n>)` (#3124): otherwise nothing says when it should go.
 * - Every run checks the form: a comment that says it waits, in any other words, is reported.
 * - The full run also asks GitHub for each ticket's state and reports one that is closed or is not
 *   an issue: the work it waited on is done, so the marker and the code it excuses should go. It
 *   reads the tracker, so it runs daily (`.github/workflows/flaky-tests.yml`), not on pull requests,
 *   where a ticket closing would block unrelated work; `--structure-only` is in `npm run rules:check`.
 *
 * Usage:
 *   node scripts/check-allow-markers.mjs --structure-only
 *   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/check-allow-markers.mjs
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { ESLint } from 'eslint';

import plugin from '../eslint-rules/index.mjs';
import { githubIssueState } from './check-flaky-tests.mjs';
import * as balldontlieLeagueNames from './check-balldontlie-league-names.mjs';
import * as computedTestWrites from './check-computed-test-writes.mjs';

const PLUGIN_PREFIX = 'poolmaster';
const MARKER_PREFIX = 'poolmaster-allow-';
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// The rules and checks themselves, and their tests, spell every marker word as data.
const OWN_SOURCE = /^(eslint-rules\/|scripts\/[^/]+\.mjs$)/;
// A marker is a comment that starts with the word: `// poolmaster-allow-x: …` or, in JSX, `{/* … */}`.
const MARKER_COMMENT = /(?:\/\/|\/\*)\s*(poolmaster-allow-[a-z]+(?:-[a-z]+)*)/g;
// The word with its colon anywhere else (a doc-block line, or after other words) is a marker no rule
// reads: `allowMarkers` takes only a comment that starts with the word. Prose without the colon is fine.
const MISPLACED_MARKER = /(?<!(?:\/\/|\/\*)\s*)(poolmaster-allow-[a-z]+(?:-[a-z]+)*)\s*:/g;

// A marker that waits on other work names its open ticket last: `<reason> (waits on #<n>)` (#3124).
const WAITS_ON_FORM = /\(waits on #([1-9]\d*)\)$/;
// Words that say a marker waits on a ticket: `(waits on …` or `waits on #12`, but not prose such as `the read it waits on`.
const WAITS_ON_WORDS = /\(\s*waits? on\b|waits? on\s+#?\d/i;
const WAITS_ON_HINT = '"(waits on #<issue>)"';

const SCRIPT_OWNERS = [
  ['scripts/check-computed-test-writes.mjs', computedTestWrites],
  ['scripts/check-balldontlie-league-names.mjs', balldontlieLeagueNames],
];

/**
 * Every marker comment in a file's text: `{ line, marker, comment, waitsOn }`, lines counted from 1.
 * `comment` is the marker's text to the end of its comment; `waitsOn` the issue number of a marker
 * written in the waiting form, `… (waits on #<n>)` as the last thing in the comment, else null.
 */
export function findMarkers(text) {
  const markers = [];
  text.split('\n').forEach((content, index) => {
    for (const match of content.matchAll(MARKER_COMMENT)) {
      const comment = content.slice(match.index).replace(/\*\/.*$/, '').trim();
      const waiting = WAITS_ON_FORM.exec(comment);
      markers.push({ line: index + 1, marker: match[1], comment, waitsOn: waiting ? Number(waiting[1]) : null });
    }
  });
  return markers;
}

/** Each marker word with its colon that does not start its comment: `{ line, marker }`. */
export function findMisplacedMarkers(text) {
  const misplaced = [];
  text.split('\n').forEach((content, index) => {
    for (const match of content.matchAll(MISPLACED_MARKER)) misplaced.push({ line: index + 1, marker: match[1] });
  });
  return misplaced;
}

/**
 * Who reads each marker word: `{ marker, rule }` for a local ESLint rule (its id as configured), or
 * `{ marker, script, readsMarkersIn }` for a check script.
 */
export async function markerOwners() {
  const owners = Object.entries(plugin.rules)
    .filter(([, rule]) => typeof rule.meta?.allowMarker === 'string' && rule.meta.allowMarker.startsWith(MARKER_PREFIX))
    .map(([name, rule]) => ({ marker: rule.meta.allowMarker, rule: `${PLUGIN_PREFIX}/${name}` }));
  for (const [script, module] of SCRIPT_OWNERS) {
    owners.push({ marker: module.ALLOW_MARKER, script, readsMarkersIn: module.readsMarkersIn });
  }
  return owners;
}

function isOn(setting) {
  const severity = Array.isArray(setting) ? setting[0] : setting;
  return severity !== undefined && severity !== 0 && severity !== 'off';
}

/** `(path, ruleId) => Promise<boolean>`: whether ESLint's resolved config turns the rule on for that file. */
export function ruleRunsIn(eslint = new ESLint()) {
  const configs = new Map();
  return async (path, rule) => {
    if (!configs.has(path)) {
      configs.set(path, (await eslint.isPathIgnored(path)) ? null : (await eslint.calculateConfigForFile(path)) ?? null);
    }
    const config = configs.get(path);
    return Boolean(config && isOn(config.rules?.[rule]));
  };
}

/**
 * Each marker that sits where its word excuses nothing, as `<path>:<line>: <what is wrong>`.
 * `files` is `[{ path, text }]`; `ruleRuns(path, ruleId)` answers whether a rule runs on a file.
 */
export async function findPlacementProblems(files, { owners, ruleRuns }) {
  const byMarker = new Map(owners.map((owner) => [owner.marker, owner]));
  const problems = [];
  for (const { path, text } of files) {
    for (const { line, marker } of findMisplacedMarkers(text)) {
      problems.push(`${path}:${String(line)}: ${marker} is not a marker: put it at the start of its own comment, where its rule reads it`);
    }
    for (const { line, marker } of findMarkers(text)) {
      const at = `${path}:${String(line)}: ${marker}`;
      const owner = byMarker.get(marker);
      if (!owner) problems.push(`${at} is read by no rule or check; delete it`);
      else if (owner.rule && !(await ruleRuns(path, owner.rule))) problems.push(`${at} excuses nothing: ${owner.rule} does not run on this file; delete it`);
      else if (owner.script && !owner.readsMarkersIn(path)) problems.push(`${at} excuses nothing: ${owner.script} does not read this file; delete it`);
    }
  }
  return problems;
}

/**
 * Each marker that says it waits on something but is not in the one waiting form, as
 * `<path>:<line>: <what is wrong>`. Needs no network: it runs with every lint.
 */
export function findWaitingFormProblems(files) {
  const problems = [];
  for (const { path, text } of files) {
    for (const { line, marker, comment, waitsOn } of findMarkers(text)) {
      if (waitsOn === null && WAITS_ON_WORDS.test(comment)) {
        problems.push(`${path}:${String(line)}: ${marker} says it waits but not in the one form: end the reason with ${WAITS_ON_HINT}, one open ticket`);
      }
    }
  }
  return problems;
}

/**
 * Each marker that waits on a ticket that is closed or is not an issue. `issueState(number)`
 * answers 'open', 'closed', or null when no such issue exists (a pull request's number counts as
 * none), as `githubIssueState` from scripts/check-flaky-tests.mjs does; each ticket is asked once.
 */
export async function findTicketProblems(files, { issueState }) {
  const states = new Map();
  const problems = [];
  for (const { path, text } of files) {
    for (const { line, marker, waitsOn } of findMarkers(text)) {
      if (waitsOn === null) continue;
      if (!states.has(waitsOn)) states.set(waitsOn, await issueState(waitsOn));
      const state = states.get(waitsOn);
      const at = `${path}:${String(line)}: ${marker} waits on #${String(waitsOn)}`;
      if (state === null) problems.push(`${at}, which is not an issue`);
      else if (state !== 'open') problems.push(`${at}, which is closed: the work it waited on is done, so fix the code and delete the marker, or name the open ticket it waits on now`);
    }
  }
  return problems;
}

/** The tracked source files that hold a marker comment, as `[{ path, text }]`. */
export function trackedFilesWithMarkers() {
  const listed = spawnSync('git', ['grep', '-l', '--untracked', MARKER_PREFIX], { encoding: 'utf8' });
  if (listed.status !== 0 && listed.status !== 1) throw new Error(listed.stderr);
  return listed.stdout.split('\n')
    .filter((path) => path && SOURCE.test(path) && !OWN_SOURCE.test(path) && !path.includes('node_modules/'))
    .map((path) => ({ path, text: readFileSync(path, 'utf8') }));
}

async function main(argv) {
  const files = trackedFilesWithMarkers();
  const problems = [
    ...await findPlacementProblems(files, { owners: await markerOwners(), ruleRuns: ruleRunsIn() }),
    ...findWaitingFormProblems(files),
  ];
  if (!argv.includes('--structure-only') && problems.length === 0) {
    const token = process.env.GITHUB_TOKEN;
    const repository = process.env.GITHUB_REPOSITORY;
    if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required (or pass --structure-only).');
    problems.push(...await findTicketProblems(files, { issueState: githubIssueState({ token, repository }) }));
  }
  if (problems.length > 0) {
    console.error('Allow markers (rules/workflow-rules.md §3 *Allow markers*):');
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
    return;
  }
  const markers = files.flatMap((file) => findMarkers(file.text));
  const waiting = markers.filter((marker) => marker.waitsOn !== null).length;
  console.log(`Allow markers: ${String(markers.length)} in ${String(files.length)} files, each where its rule or check reads it; ${String(waiting)} wait on a ticket.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
