// #2441 -- measures how long each integration and functional test file takes in CI and writes
// tests/support/test-file-durations.json, which tests/support/duration-sequencer.cjs uses to
// split those suites, and the season suite, across shards by time. It runs no tests: it reads the shard jobs' logs of
// the last few green CI and season suite gate runs on main through `gh api` and takes each file's median.
//
// A file's time is the gap between its PASS/FAIL line and the line before it, so it includes
// the file's compile and coverage cost, which Jest's own per-file figure leaves out. The first
// file of a shard also carries that shard's start-up.
//
// It also prints a report: each shard job's wall time per run, each suite's total, and what the
// slowest shard would take at the current shard count and its neighbours. The weekly CI timing
// check reads that report to recommend changes.
//
// CLI: node scripts/update-test-durations.mjs [--runs N] [--repo owner/name] [--report-only]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { planShards } = require('../tests/support/duration-plan.cjs');

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DURATIONS_PATH = 'tests/support/test-file-durations.json';
// The season rows are `season / season-rows` in a run the season gate calls and `season-rows` in
// season.yml's own run, which is main's season run for now.
export const SHARD_JOB = /^(?:service-(integration|functional-api)-tests|(?:season \/ )?season-rows) \((\d+)\/(\d+)\)$/;
const SHARD_WORKFLOWS = ['ci.yml', 'season-gate.yml', 'season.yml'];
const SUITES = { integration: 'tests/integration/', 'functional-api': 'tests/functional/', season: 'tests/season/' };

const TIMESTAMPED = /^﻿?(\d{4}-\d\d-\d\dT[\d:.]+Z) (.*)$/;
const RESULT = /^(?:PASS|FAIL) (tests\/\S+)/;

/** Seconds per test file from one shard job's log; the clock starts at the `--shard=` command. */
export function parseJobLog(text) {
  const out = [];
  let previous = null;
  for (const line of text.split('\n')) {
    const match = TIMESTAMPED.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    const at = Date.parse(match[1]);
    const body = match[2];
    if (previous === null) {
      if (/--shard=\d+\/\d+/.test(body)) previous = at;
      continue;
    }
    const result = RESULT.exec(body);
    if (!result) continue;
    out.push({ file: result[1], seconds: Math.round((at - previous) / 100) / 10 });
    previous = at;
  }
  return out;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median seconds per file over several logs' samples, rounded to a tenth, sorted by path. */
export function combineSamples(samples, exists = () => true) {
  const byFile = new Map();
  for (const { file, seconds } of samples) {
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(seconds);
  }
  return Object.fromEntries(
    [...byFile.keys()]
      .filter(exists)
      .sort()
      .map((file) => [file, Math.round(median(byFile.get(file)) * 10) / 10]),
  );
}

/** The shard count each suite's matrix job declares in ci.yml, e.g. `(${{ matrix.shard }}/6)`. */
export function shardCounts(workflowText) {
  const counts = {};
  for (const suite of Object.keys(SUITES)) {
    const match = new RegExp(`name: service-${suite}-tests \\(\\$\\{\\{ matrix\\.shard \\}\\}/(\\d+)\\)`).exec(
      workflowText,
    );
    if (match) counts[suite] = Number(match[1]);
  }
  return counts;
}

/** Slowest and fastest shard, in minutes of test time, for each candidate shard count. */
export function projectShards(seconds, suitePrefix, candidates) {
  const files = Object.keys(seconds).filter((file) => file.startsWith(suitePrefix));
  return candidates.map((count) => {
    const plan = planShards(files, seconds, count).map((shard) => shard.seconds / 60);
    return { count, maxMinutes: Math.max(...plan), minMinutes: Math.min(...plan) };
  });
}

function gh(args, { raw = false } = {}) {
  const text = execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return raw ? text : JSON.parse(text);
}

function minutesBetween(start, end) {
  return (Date.parse(end) - Date.parse(start)) / 60000;
}

function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(name);
    return at === -1 ? fallback : argv[at + 1];
  };
  const runCount = Number(option('--runs', '5'));
  const repo = option('--repo', 'derek-dorazio/pool-master');
  const reportOnly = argv.includes('--report-only');

  // The integration and functional shards run in CI; the season shards in the season suite gate's
  // push runs (none while main's season run is season.yml's own) and in season.yml's. A season.yml
  // run that skipped its rows has no shard job, so the loop below passes over it; more of its
  // runs are read so that enough of them played.
  const runs = SHARD_WORKFLOWS.flatMap(
    (workflow) =>
      gh([`repos/${repo}/actions/workflows/${workflow}/runs?branch=main&event=push&status=success&per_page=${workflow === 'season.yml' ? runCount * 6 : runCount}`])
        .workflow_runs,
  );
  const samples = [];
  const jobMinutes = new Map();
  for (const run of runs) {
    const jobs = gh([`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`]).jobs;
    for (const job of jobs) {
      if (!SHARD_JOB.test(job.name) || job.conclusion !== 'success') continue;
      if (!jobMinutes.has(job.name)) jobMinutes.set(job.name, []);
      jobMinutes.get(job.name).push(minutesBetween(job.started_at, job.completed_at));
      samples.push(...parseJobLog(gh([`repos/${repo}/actions/jobs/${job.id}/logs`], { raw: true })));
    }
  }
  const seconds = combineSamples(samples, (file) => fs.existsSync(path.join(rootDir, file)));

  console.log(`CI runs read: ${runs.map((run) => `${run.id} (${run.head_sha.slice(0, 7)})`).join(', ')}`);
  console.log('\nShard job wall time, minutes (min / median / max):');
  for (const name of [...jobMinutes.keys()].sort()) {
    const values = jobMinutes.get(name);
    console.log(`  ${name}: ${Math.min(...values).toFixed(1)} / ${median(values).toFixed(1)} / ${Math.max(...values).toFixed(1)}`);
  }
  const counts = shardCounts(fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8'));
  for (const [suite, prefix] of Object.entries(SUITES)) {
    const files = Object.entries(seconds).filter(([file]) => file.startsWith(prefix));
    const total = files.reduce((sum, [, s]) => sum + s, 0) / 60;
    const slowest = files.sort((a, b) => b[1] - a[1]).slice(0, 3);
    console.log(`\n${suite}: ${files.length} files, ${total.toFixed(1)} min of tests; slowest ${slowest.map(([f, s]) => `${path.basename(f)} ${s}s`).join(', ')}`);
    const current = counts[suite];
    if (!current) continue;
    const candidates = [current - 1, current, current + 1, current + 2].filter((n) => n >= 1);
    for (const { count, maxMinutes, minMinutes } of projectShards(seconds, prefix, candidates)) {
      console.log(`  ${count} shards${count === current ? ' (current)' : ''}: slowest ${maxMinutes.toFixed(1)} min, fastest ${minMinutes.toFixed(1)} min of tests`);
    }
  }

  if (reportOnly) return;
  const document = {
    $comment:
      '#2441 -- seconds per test file in CI (median over the runs named), read by tests/support/duration-sequencer.cjs to split shards by time. Regenerate with `node scripts/update-test-durations.mjs`; never edit by hand.',
    runs: runs.map((run) => run.head_sha.slice(0, 7)),
    seconds,
  };
  fs.writeFileSync(path.join(rootDir, DURATIONS_PATH), `${JSON.stringify(document, null, 2)}\n`);
  console.log(`\nWrote ${DURATIONS_PATH} (${Object.keys(seconds).length} files).`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
