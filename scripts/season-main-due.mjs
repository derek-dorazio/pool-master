// Whether a season run on main should play its rows (season.yml's `main-moved` job).
//
// FOR NOW (Derek 2027-01-02, #3260 and #4650) main's season run is the only one: no pull request
// plays the rows before it merges. A push to main starts the run, and it plays its rows once for
// every three backend merges. A backend merge is a commit on main whose files the season suite
// covers (scripts/ci-changed-areas.mjs, `season`); a web-app-only or documentation-only merge
// does not count. The schedule is the backstop: with fewer than three, the rows still play once
// four hours have passed since they last did and at least one backend merge has landed.
//
// The rule, over the earlier runs on main, newest first:
// - The last finished run is the newest one that failed (whether or not a row had started: a run
//   that failed while planning its shards is as red as one whose rows failed) or that is green
//   and played its rows. A green run that skipped its rows says nothing and is passed over.
// - none is found: play.
// - it failed: play. Main is red, so every run plays until one is green, and a run that skipped
//   its rows never reports green over a red main. A run still playing does not change this.
// - Otherwise count the backend merges since the newest run that played its rows, finished green
//   or still playing: three or more, play; at least one and that run began four hours ago or
//   more, play; else skip.
// Anything that goes wrong while looking or counting plays the rows.
//
// CLI: node scripts/season-main-due.mjs [--last-green]   (reads GITHUB_REPOSITORY, GITHUB_RUN_ID and
// GH_TOKEN; writes `moved=true|false` to $GITHUB_OUTPUT and a line to stdout)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { classifyChanges } from './ci-changed-areas.mjs';

export const BACKEND_MERGES_PER_SEASON_RUN = 3;
export const PLAY_MAIN_AT_LEAST_EVERY_MS = 4 * 60 * 60 * 1000;

const FAILED = ['failure', 'timed_out', 'startup_failure'];

/**
 * @typedef {{ conclusion: string | null, createdAt: string, headSha: string, played: boolean }} EarlierRun
 * `conclusion` is null while the run is going; `played` says a season-rows job ran or is running.
 */

/** The run the backend merges are counted from: the newest that played its rows and did not fail. */
export function countedFrom(/** @type {EarlierRun[]} */ runs) {
  return runs.find((run) => run.played && (run.conclusion === 'success' || run.conclusion === null)) ?? null;
}

/**
 * @param {{ runs: EarlierRun[], backendMergesSince: (sha: string) => number, now: Date }} input
 *   the earlier runs on main, newest first, and a count of the backend merges after a commit
 * @returns {{ play: boolean, reason: string }}
 */
export function seasonMainDue({ runs, backendMergesSince, now }) {
  const lastFinished = runs.find((run) => FAILED.includes(run.conclusion) || (run.conclusion === 'success' && run.played));
  if (!lastFinished) return { play: true, reason: 'no earlier run on main finished with its rows played' };
  if (lastFinished.conclusion !== 'success') {
    return { play: true, reason: `the last finished run ended ${lastFinished.conclusion} (${lastFinished.headSha})` };
  }
  const from = countedFrom(runs);
  const merges = backendMergesSince(from.headSha);
  if (merges >= BACKEND_MERGES_PER_SEASON_RUN) {
    return { play: true, reason: `${merges} backend merges since the rows last played (${from.headSha})` };
  }
  const age = now.getTime() - new Date(from.createdAt).getTime();
  if (merges > 0 && age >= PLAY_MAIN_AT_LEAST_EVERY_MS) {
    return { play: true, reason: `${merges} backend merge(s) have waited since ${from.createdAt} (${from.headSha})` };
  }
  return { play: false, reason: `${merges} backend merge(s) since the rows last played at ${from.createdAt} (${from.headSha})` };
}

/** The commit of the newest green run that played its rows: the faults of a red run came after it. */
export function lastGreenPlayedSha(runs) {
  return runs.find((run) => run.conclusion === 'success' && run.played)?.headSha ?? null;
}

/** Says `play` for any failure to look or count, so a lookup that breaks never skips the rows. */
export function seasonMainDueOrPlay(readRuns, backendMergesSince, { now }) {
  try {
    return seasonMainDue({ runs: readRuns(), backendMergesSince, now });
  } catch (error) {
    return { play: true, reason: `could not read the earlier runs or count the merges, so the rows play: ${String(error.message).split('\n')[0]}` };
  }
}

/** Of the commits' file lists, how many the season suite covers. */
export function countBackendMerges(commitFiles) {
  return commitFiles.filter((files) => classifyChanges(files).season).length;
}

/** The backend merges on this checkout after `sha`; needs the full history (`fetch-depth: 0`). */
function backendMergesInCheckoutSince(sha) {
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const commits = git(['rev-list', '--first-parent', `${sha}..HEAD`]).split('\n').filter(Boolean);
  return countBackendMerges(commits.map((commit) =>
    git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--first-parent', commit]).split('\n').filter(Boolean)));
}

const STARTED_ON_MAIN_BY = ['push', 'schedule', 'workflow_dispatch'];

function api(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

/** The earlier runs on main, newest first; a run that failed needs no look at its jobs. */
function readEarlierRuns(repository, ownRunId) {
  const { workflow_runs: runs } = api(`repos/${repository}/actions/workflows/season.yml/runs?branch=main&per_page=30`);
  return runs
    .filter((run) => String(run.id) !== String(ownRunId) && STARTED_ON_MAIN_BY.includes(run.event))
    .filter((run) => run.conclusion !== 'cancelled' && run.conclusion !== 'skipped')
    .map((run) => ({
      conclusion: run.conclusion,
      createdAt: run.created_at,
      headSha: run.head_sha,
      played: FAILED.includes(run.conclusion) ? false : api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`).jobs
        .some((job) => job.name.startsWith('season-rows') && job.conclusion !== 'skipped'),
    }));
}

function main() {
  // `--last-green`: print the commit of the last green run that played its rows, or nothing (the
  // scheduled-run alarm lists the merges since it in a red run's issue).
  if (process.argv.includes('--last-green')) {
    try {
      const sha = lastGreenPlayedSha(readEarlierRuns(process.env.GITHUB_REPOSITORY, process.env.REPORTED_RUN_ID));
      if (sha) console.log(sha);
    } catch {
      // No list in the issue is better than no issue.
    }
    return;
  }
  const decision = seasonMainDueOrPlay(
    () => readEarlierRuns(process.env.GITHUB_REPOSITORY, process.env.GITHUB_RUN_ID),
    backendMergesInCheckoutSince,
    { now: new Date() },
  );
  console.log(`${decision.play ? 'play' : 'skip'}: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `moved=${decision.play}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
