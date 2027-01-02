import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { seasonMainDue } from './season-main-due.mjs';

const now = new Date('2027-01-02T12:00:00Z');
const played = (over) => ({ conclusion: 'success', createdAt: '2027-01-02T06:00:00Z', headSha: 'aaa', ...over });

describe("main's season run plays its rows at most every four hours", () => {
  it('plays when no earlier run on main played its rows', () => {
    assert.equal(seasonMainDue({ lastPlayed: null, now, sha: 'bbb' }).play, true);
  });

  it('plays when main moved and the last run that played began more than four hours ago', () => {
    assert.equal(seasonMainDue({ lastPlayed: played(), now, sha: 'bbb' }).play, true);
  });

  it('skips when a green run played main less than four hours ago, even though main moved', () => {
    assert.equal(seasonMainDue({ lastPlayed: played({ createdAt: '2027-01-02T08:00:01Z' }), now, sha: 'bbb' }).play, false);
  });

  it('skips when a run that is still playing began less than four hours ago', () => {
    assert.equal(seasonMainDue({ lastPlayed: played({ conclusion: null, createdAt: '2027-01-02T11:50:00Z' }), now, sha: 'bbb' }).play, false);
  });

  it('skips when the last green run already played this commit, however long ago', () => {
    assert.equal(seasonMainDue({ lastPlayed: played({ createdAt: '2027-01-01T06:00:00Z', headSha: 'bbb' }), now, sha: 'bbb' }).play, false);
  });

  it('plays when the last run that played its rows failed, even minutes ago and on this commit, so a skipped run never reports green over a red main', () => {
    for (const conclusion of ['failure', 'timed_out']) {
      assert.equal(seasonMainDue({ lastPlayed: played({ conclusion, createdAt: '2027-01-02T11:55:00Z', headSha: 'bbb' }), now, sha: 'bbb' }).play, true, conclusion);
    }
  });
});

describe("main's season run in the workflows", () => {
  const read = (file) => parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
  const season = read('season.yml');
  const alarm = read('scheduled-run-alarm.yml');

  it('starts on a push to main and on a schedule, and asks whether the rows are due before it plays them', () => {
    assert.deepEqual(season.on.push.branches, ['main']);
    assert.ok(season.on.schedule.length > 0);
    assert.equal(season.jobs['main-moved'].if, "${{ contains(fromJSON('[\"push\",\"schedule\"]'), github.event_name) }}");
    assert.ok(season.jobs['main-moved'].steps.some((step) => step.run === 'node scripts/season-main-due.mjs'));
    assert.deepEqual(season.jobs.rows.needs, ['main-moved']);
    assert.match(season.jobs.rows.if, /needs\.main-moved\.outputs\.moved != 'false'/);
  });

  it('keeps a pushed run and a scheduled run on main in one group that never cancels a running one', () => {
    assert.match(season.concurrency.group, /contains\(fromJSON\('\["push","schedule"\]'\), github\.event_name\) && 'main'/);
    assert.equal(season.concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}");
  });

  it("raises the alarm for a failed season run a push to main started, and for no other workflow's pushes", () => {
    const condition = alarm.jobs.report.if;
    assert.match(condition, /github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.name == 'Full-season suite'/);
  });
});
