// Whether a season run on main should play its rows (season.yml's `main-moved` job).
//
// Main's season run starts on every push to main and on a schedule, and plays its rows at most
// once every four hours: the first push after four quiet hours plays main, the pushes in between
// cost this one short job, and the schedule is the net for a main nobody pushes to (GitHub starts
// scheduled runs hours late, so the schedule alone would leave main unplayed for most of a day).
//
// The rule, over the earlier runs on main, newest first:
// - The last finished run is the newest one that failed (whether or not a row had started: a run
//   that failed while planning its shards is as red as one whose rows failed) or that is green
//   and played its rows. A green run that skipped its rows says nothing and is passed over.
// - it failed: play. Main is red, so every run plays until one is green, and a run that skipped
//   its rows never reports green over a red main. A run still playing does not change this.
// - none is found: play.
// - it is green, and a run is still playing rows it began less than four hours ago: skip.
// - it is green and began less than four hours ago: skip.
// - it is green and played this same commit: skip, there is nothing new to learn.
// - otherwise: play.
// Anything that goes wrong while looking plays the rows.
//
// CLI: node scripts/season-main-due.mjs   (reads GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA and
// GH_TOKEN; writes `moved=true|false` to $GITHUB_OUTPUT and a line to stdout)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PLAY_MAIN_AT_MOST_EVERY_MS = 4 * 60 * 60 * 1000;

const FAILED = ['failure', 'timed_out', 'startup_failure'];

/**
 * @typedef {{ conclusion: string | null, createdAt: string, headSha: string, played: boolean }} EarlierRun
 * `conclusion` is null while the run is going; `played` says a season-rows job ran or is running.
 * @param {{ runs: EarlierRun[], now: Date, sha: string }} input the earlier runs on main, newest first
 * @returns {{ play: boolean, reason: string }}
 */
export function seasonMainDue({ runs, now, sha }) {
  const lastFinished = runs.find((run) => FAILED.includes(run.conclusion) || (run.conclusion === 'success' && run.played));
  if (!lastFinished) return { play: true, reason: 'no earlier run on main finished with its rows played' };
  if (lastFinished.conclusion !== 'success') {
    return { play: true, reason: `the last finished run ended ${lastFinished.conclusion} (${lastFinished.headSha})` };
  }
  const recent = (run) => now.getTime() - new Date(run.createdAt).getTime() < PLAY_MAIN_AT_MOST_EVERY_MS;
  const playing = runs.find((run) => run.conclusion === null && run.played && recent(run));
  if (playing) return { play: false, reason: `a run began playing main at ${playing.createdAt} and the last finished one was green` };
  if (recent(lastFinished)) return { play: false, reason: `a green run played main at ${lastFinished.createdAt} (${lastFinished.headSha})` };
  if (lastFinished.headSha === sha) return { play: false, reason: `the last green run already played this commit (${sha})` };
  return { play: true, reason: `main moved since the last green run that played its rows (${lastFinished.headSha}, ${lastFinished.createdAt})` };
}

/** Says `play` for any failure to look, so a lookup that breaks never skips the rows. */
export function seasonMainDueOrPlay(readRuns, { now, sha }) {
  try {
    return seasonMainDue({ runs: readRuns(), now, sha });
  } catch (error) {
    return { play: true, reason: `could not read the earlier runs, so the rows play: ${String(error.message).split('\n')[0]}` };
  }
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
  const decision = seasonMainDueOrPlay(
    () => readEarlierRuns(process.env.GITHUB_REPOSITORY, process.env.GITHUB_RUN_ID),
    { now: new Date(), sha: process.env.GITHUB_SHA },
  );
  console.log(`${decision.play ? 'play' : 'skip'}: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `moved=${decision.play}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
