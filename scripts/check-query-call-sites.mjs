/**
 * The repository query gate (rules/testing-rules.md §9C *Every Query Runs In A Repository Test*):
 * every Prisma query call in core-api source runs against Postgres in the integration suite.
 *
 * Line coverage cannot prove this: a repository file can meet its floor while one of its queries
 * never runs, and a unit test's mocked repository answers for a query that may be wrong (code-scan
 * finding A1 shipped that way). So the gate checks each query call by itself:
 *
 *   1. `scripts/query-call-sites.mjs` lists every query call with its key and location.
 *   2. The integration run's recorder (`tests/integration/query-call-site-recorder.ts`) writes, per
 *      test file, the locations of the query calls that file ran.
 *   3. This script maps the locations to keys. A call counts as tested when a repository test ran
 *      it: the query's stack reaches the test's own code (the test called the repository, or a
 *      service that calls it, against Postgres). A query a route ran for an `app.inject` call does
 *      not count, and nothing a contract-verification file ran counts.
 *
 * `scripts/query-call-site-baseline.json` lists the calls that were untested when the gate began,
 * each with the ticket that tests it. It only shrinks. The check fails on:
 *   - an untested call that is not in the baseline (a new query, or a changed one whose key moved),
 *   - a baseline entry that is now tested (take it out), or that no longer exists.
 *
 * Usage:
 *   node scripts/check-query-call-sites.mjs <records dir>...      check
 *   node scripts/check-query-call-sites.mjs --untested <dir>...   print untested calls by folder
 *   node scripts/check-query-call-sites.mjs --write-baseline <dir>...  rewrite the baseline (setup only)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { findQueryCallSites, QUERY_OPERATIONS } from './query-call-sites.mjs';

export const BASELINE_FILE = 'scripts/query-call-site-baseline.json';
/** Contract verification checks response shapes; it is not a test of the queries it happens to run. */
export const EXCLUDED_TEST_FILE = /(^|\/)contract-verification[^/]*\.integration\.ts$/;

/** Every `{ testFile, locations }` record in `dirs`, searched one level down too (CI artifacts). */
export function readRecords(dirs) {
  const records = [];
  const visit = (dir, depth) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < 2) visit(path, depth + 1);
      else if (entry.isFile() && entry.name.endsWith('.json')) records.push(JSON.parse(readFileSync(path, 'utf8')));
    }
  };
  for (const dir of dirs) visit(dir, 0);
  return records;
}

/**
 * Maps recorded locations to call-site keys. A location matches the site on the same file and line;
 * when a line holds several, the nearest column. `field` picks `directLocations` (a repository
 * test's calls, the gate) or `locations` (any call, a route's included).
 * Returns `{ tested: Map<key, Set<testFile>>, unmatched }`.
 */
export function matchRecords(sites, records, { field = 'directLocations' } = {}) {
  const byLine = new Map();
  for (const site of sites) {
    const lineKey = `${site.file}:${site.line}`;
    if (!byLine.has(lineKey)) byLine.set(lineKey, []);
    byLine.get(lineKey).push(site);
  }
  const tested = new Map();
  const unmatched = new Set();
  for (const record of records) {
    if (EXCLUDED_TEST_FILE.test(record.testFile)) continue;
    for (const location of record[field] ?? []) {
      const [file, line, column] = location.split(':');
      const candidates = byLine.get(`${file}:${line}`);
      if (!candidates) {
        unmatched.add(location);
        continue;
      }
      const site = candidates.reduce((best, next) =>
        Math.abs(next.column - Number(column)) < Math.abs(best.column - Number(column)) ? next : best,
      );
      if (!tested.has(site.key)) tested.set(site.key, new Set());
      tested.get(site.key).add(record.testFile);
    }
  }
  return { tested, unmatched: [...unmatched].sort() };
}

/**
 * Sorts the recorded locations that match no query call by what their source line holds:
 * - `raw`: a `$queryRaw` / `$executeRaw` call. Raw SQL is outside this gate; `poolmaster/no-raw-sql` and its
 *   allow marker govern it.
 * - `missed`: a line that reads like a model query call the inventory did not find (a receiver it could not
 *   type). The gate fails on these, since such a call is never checked.
 * - `caller`: a line with no query on it (a wrapper such as the request read memo, or a frame Prisma's stack
 *   reached before the query's own). Harmless: an unmatched location marks no call tested, so the worst it
 *   does is leave a call reported untested.
 */
export function classifyUnmatched(locations, readLine) {
  const operations = [...QUERY_OPERATIONS].join('|');
  const queryCall = new RegExp(`\\.\\s*(${operations})\\s*(<[^>]*>)?\\s*\\(`);
  const result = { raw: [], missed: [], caller: [] };
  for (const location of locations) {
    const [file, line] = location.split(':');
    const text = readLine(file, Number(line)) ?? '';
    if (/\$(query|execute)Raw/.test(text)) result.raw.push(location);
    else if (queryCall.test(text)) result.missed.push(location);
    else result.caller.push(location);
  }
  return result;
}

/** The shard directories that sent no records, when `expected` shards (named `...-shard-<n>`) should have. */
export function missingShards(dir, expected) {
  const present = new Set(
    (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
      .filter((entry) => entry.isDirectory() && readdirSync(join(dir, entry.name)).some((name) => name.endsWith('.json')))
      .map((entry) => Number(entry.name.match(/shard-(\d+)$/)?.[1])),
  );
  return Array.from({ length: expected }, (_, index) => index + 1).filter((shard) => !present.has(shard));
}

/** The gate's findings: `{ untestedNew, nowTested, gone, untested }`, each a sorted key list. */
export function checkQueryCallSites({ sites, tested, baseline }) {
  const keys = new Set(sites.map((site) => site.key));
  const untested = sites.filter((site) => !tested.has(site.key)).map((site) => site.key);
  return {
    untested,
    untestedNew: untested.filter((key) => !(key in baseline)),
    nowTested: Object.keys(baseline).filter((key) => keys.has(key) && tested.has(key)).sort(),
    gone: Object.keys(baseline).filter((key) => !keys.has(key)).sort(),
  };
}

/** Untested keys grouped by source folder, for ticketing. */
export function groupByFolder(keys) {
  const groups = new Map();
  for (const key of keys) {
    const file = key.split('#')[0];
    const folder = file.replace(/^packages\/core-api\/src\//, '').replace(/\/[^/]+$/, '');
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(key);
  }
  return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

function main(argv) {
  const mode = argv.find((arg) => arg === '--untested' || arg === '--write-baseline') ?? '--check';
  const shardsArg = argv.find((arg) => arg.startsWith('--shards='));
  const dirs = argv.filter((arg) => !arg.startsWith('--'));
  if (dirs.length === 0) dirs.push('coverage/query-call-sites');
  if (shardsArg) {
    const missing = dirs.flatMap((dir) => missingShards(dir, Number(shardsArg.split('=')[1])));
    if (missing.length > 0) {
      console.error(
        `Query call-site records missing for shard ${missing.join(', ')}: that shard failed or was cancelled, so its ` +
          'test files would look untested. Fix the shard first; this gate runs on a full set.',
      );
      return 1;
    }
  }
  const records = readRecords(dirs);
  if (records.length === 0) {
    console.error(`No query call-site records in ${dirs.join(', ')}: run the integration suite first.`);
    return 1;
  }
  const sites = findQueryCallSites();
  const { tested, unmatched } = matchRecords(sites, records);
  const { tested: ranAtAll, unmatched: unmatchedAtAll } = matchRecords(sites, records, { field: 'locations' });
  const baseline = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) : {};
  const result = checkQueryCallSites({ sites, tested, baseline });

  if (mode === '--untested') {
    for (const [folder, keys] of groupByFolder(result.untested)) {
      console.log(`\n${folder} (${keys.length})`);
      for (const key of keys) {
        const note = ranAtAll.has(key) ? 'route only' : 'never runs';
        console.log(`  ${key.slice(key.indexOf('#') + 1)}  [${key.split('#')[0].split('/').at(-1)}] ${note}`);
      }
    }
    const viaRouteOnly = result.untested.filter((key) => ranAtAll.has(key)).length;
    console.log(
      `\n${result.untested.length} of ${sites.length} query calls have no repository test; ` +
        `${viaRouteOnly} of them run only through a route, ${result.untested.length - viaRouteOnly} never run.`,
    );
    return 0;
  }
  if (mode === '--write-baseline') {
    const next = Object.fromEntries(result.untested.map((key) => [key, baseline[key] ?? 'untested when the gate began']));
    writeFileSync(BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Wrote ${result.untested.length} untested query calls to ${BASELINE_FILE}.`);
    return 0;
  }

  console.log(
    `Repository query gate: ${sites.length - result.untested.length} of ${sites.length} query calls run in a repository test; ` +
      `${result.untested.length - result.untestedNew.length} untested in the baseline (${BASELINE_FILE}).`,
  );
  const sourceLines = new Map();
  const readLine = (file, line) => {
    if (!sourceLines.has(file)) sourceLines.set(file, existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []);
    return sourceLines.get(file)[line - 1];
  };
  const unplaced = classifyUnmatched([...new Set([...unmatched, ...unmatchedAtAll])].sort(), readLine);
  if (unplaced.raw.length + unplaced.caller.length > 0) {
    console.log(
      `\n${unplaced.raw.length + unplaced.caller.length} recorded locations match no query call and are safe to leave: ` +
        'raw SQL is outside this gate, and a caller frame marks no call tested.',
    );
    for (const location of unplaced.raw) console.log(`  raw SQL  ${location}`);
    for (const location of unplaced.caller) console.log(`  caller   ${location}`);
  }
  let failed = false;
  const report = (title, keys, advice) => {
    if (keys.length === 0) return;
    failed = true;
    console.error(`\n${title} (${keys.length}):`);
    for (const key of keys) console.error(`  ${key}`);
    console.error(advice);
  };
  report(
    'Query calls no repository test runs',
    result.untestedNew,
    'Add a repository integration test that calls each one against Postgres with seeded rows and asserts what it ' +
      'returns or writes; a route test running it does not count (rules/testing-rules.md §9C).',
  );
  report(
    'Recorded query calls the inventory missed',
    unplaced.missed,
    'scripts/query-call-sites.mjs found no query call on these lines, so the gate never checks them. Give the ' +
      'receiver its Prisma delegate type (or teach the inventory the shape) so the call is listed.',
  );
  report(
    'Baseline entries that are now tested',
    result.nowTested,
    `Remove them from ${BASELINE_FILE}: the baseline only shrinks.`,
  );
  report('Baseline entries that no longer exist', result.gone, `Remove them from ${BASELINE_FILE}.`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
