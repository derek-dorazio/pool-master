// Whether a season run on main should play its rows (season.yml's `main-moved` job).
//
// Main's season run starts on every push to main and on a schedule, and plays its rows at most
// once every four hours: the first push after four quiet hours plays main, the pushes in between
// cost this one short job, and the schedule is the net for a main nobody pushes to (GitHub starts
// scheduled runs hours late, so the schedule alone would leave main unplayed for most of a day).
//
// The rule, over the last run on main that played its rows:
// - none found: play.
// - it failed: play. Main is red, so every run plays until one is green, and a run that skipped
//   its rows never reports green over a red main.
// - it is green or still running, and it began less than four hours ago: skip.
// - it is green and played this same commit: skip, there is nothing new to learn.
// - otherwise: play.
// Anything that goes wrong while looking (the CLI below) plays the rows.
//
// CLI: node scripts/season-main-due.mjs   (reads GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA and
// GH_TOKEN; writes `moved=true|false` to $GITHUB_OUTPUT and a line to stdout)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PLAY_MAIN_AT_MOST_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * @param {{ lastPlayed: { conclusion: string | null, createdAt: string, headSha: string } | null, now: Date, sha: string }} input
 * @returns {{ play: boolean, reason: string }}
 */
export function seasonMainDue({ lastPlayed, now, sha }) {
  if (!lastPlayed) return { play: true, reason: 'no earlier run on main played its rows' };
  const { conclusion, createdAt, headSha } = lastPlayed;
  if (conclusion !== null && conclusion !== 'success') {
    return { play: true, reason: `the last run that played its rows ended ${conclusion} (${headSha})` };
  }
  const age = now.getTime() - new Date(createdAt).getTime();
  if (age < PLAY_MAIN_AT_MOST_EVERY_MS) {
    return { play: false, reason: `a run played main ${Math.round(age / 60000)} minutes ago (${headSha})` };
  }
  if (headSha === sha) return { play: false, reason: `the last green run already played this commit (${sha})` };
  return { play: true, reason: `main moved since the last run that played its rows (${headSha}, ${createdAt})` };
}

const STARTED_ON_MAIN_BY = ['push', 'schedule', 'workflow_dispatch'];

function api(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

/** The newest earlier run on main that played its rows: a `season-rows` job that was not skipped. */
function findLastPlayed(repository, ownRunId) {
  const { workflow_runs: runs } = api(`repos/${repository}/actions/workflows/season.yml/runs?branch=main&per_page=30`);
  for (const run of runs) {
    if (String(run.id) === String(ownRunId) || !STARTED_ON_MAIN_BY.includes(run.event)) continue;
    if (run.conclusion === 'cancelled' || run.conclusion === 'skipped') continue;
    const { jobs } = api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
    if (jobs.some((job) => job.name.startsWith('season-rows') && job.conclusion !== 'skipped')) {
      return { conclusion: run.conclusion, createdAt: run.created_at, headSha: run.head_sha };
    }
  }
  return null;
}

function main() {
  let decision;
  try {
    const lastPlayed = findLastPlayed(process.env.GITHUB_REPOSITORY, process.env.GITHUB_RUN_ID);
    decision = seasonMainDue({ lastPlayed, now: new Date(), sha: process.env.GITHUB_SHA });
  } catch (error) {
    decision = { play: true, reason: `could not read the earlier runs, so the rows play: ${error.message.split('\n')[0]}` };
  }
  console.log(`${decision.play ? 'play' : 'skip'}: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `moved=${decision.play}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
