import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { seasonMainDue, seasonMainDueOrPlay } from './season-main-due.mjs';

const now = new Date('2027-01-02T12:00:00Z');
const run = (over) => ({ conclusion: 'success', createdAt: '2027-01-02T06:00:00Z', headSha: 'aaa', played: true, ...over });
const due = (runs, sha = 'bbb') => seasonMainDue({ runs, now, sha }).play;

describe("main's season run plays its rows at most every four hours", () => {
  it('plays when no earlier run on main finished with its rows played', () => {
    assert.equal(due([]), true);
    assert.equal(due([run({ played: false })]), true);
  });

  it('plays when main moved and the last green run that played began more than four hours ago', () => {
    assert.equal(due([run()]), true);
  });

  it('skips when a green run played main less than four hours ago, even though main moved', () => {
    assert.equal(due([run({ createdAt: '2027-01-02T08:00:01Z' })]), false);
  });

  it('skips when the last green run already played this commit, however long ago', () => {
    assert.equal(due([run({ createdAt: '2027-01-01T06:00:00Z', headSha: 'bbb' })]), false);
  });

  it('passes over a green run that skipped its rows and judges by the played run before it', () => {
    assert.equal(due([run({ createdAt: '2027-01-02T11:00:00Z', played: false }), run()]), true);
  });

  it('plays when the last finished run failed, even minutes ago and on this commit, so a skipped run never reports green over a red main', () => {
    for (const conclusion of ['failure', 'timed_out', 'startup_failure']) {
      assert.equal(due([run({ conclusion, createdAt: '2027-01-02T11:55:00Z', headSha: 'bbb' })]), true, conclusion);
    }
  });

  it('plays when the last finished run failed before any row started, and does not fall back to the green run before it', () => {
    assert.equal(due([run({ conclusion: 'failure', createdAt: '2027-01-02T11:00:00Z', played: false }), run({ createdAt: '2027-01-02T10:00:00Z' })]), true);
  });

  it('plays when the last finished run failed even though a run started by hand is still playing', () => {
    const playing = run({ conclusion: null, createdAt: '2027-01-02T11:55:00Z' });
    assert.equal(due([playing, run({ conclusion: 'failure', createdAt: '2027-01-02T11:00:00Z' })]), true);
  });

  it('skips when a run is still playing rows it began less than four hours ago and the last finished run was green', () => {
    const playing = run({ conclusion: null, createdAt: '2027-01-02T11:55:00Z' });
    assert.equal(due([playing, run({ createdAt: '2027-01-01T06:00:00Z' })]), false);
  });

  it('plays when the only earlier run is still playing, since nothing finished says main is green', () => {
    assert.equal(due([run({ conclusion: null, createdAt: '2027-01-02T11:55:00Z' })]), true);
  });

  it('plays when the earlier runs cannot be read', () => {
    const decision = seasonMainDueOrPlay(() => { throw new Error('HTTP 502'); }, { now, sha: 'bbb' });
    assert.equal(decision.play, true);
    assert.match(decision.reason, /HTTP 502/);
  });
});

describe("main's season run in the workflows", () => {
  const read = (file) => parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
  const season = read('season.yml');
  const alarm = read('scheduled-run-alarm.yml');

  it('starts on a push to main and on a schedule, and asks whether the rows are due before it plays them', () => {
    assert.deepEqual(season.on.push.branches, ['main']);
    assert.ok(season.on.schedule.length > 0);
    assert.equal(season.jobs['main-moved'].if, "${{ contains(fromJSON('[\"push\",\"schedule\"]'), github.event_name) && !inputs.called-by-the-gate }}");
    assert.ok(season.jobs['main-moved'].steps.some((step) => step.run === 'node scripts/season-main-due.mjs'));
    assert.deepEqual(season.jobs.rows.needs, ['main-moved']);
    assert.match(season.jobs.rows.if, /needs\.main-moved\.outputs\.moved != 'false'/);
  });

  it('always plays the rows of a run the season gate calls, whatever event started the gate', () => {
    assert.equal(season.on.workflow_call.inputs['called-by-the-gate'].type, 'boolean');
    assert.equal(read('season-gate.yml').jobs['season-rows'].with['called-by-the-gate'], true);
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
