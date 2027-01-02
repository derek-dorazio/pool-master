import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { countBackendMerges, lastGreenPlayedSha, seasonMainDue, seasonMainDueOrPlay } from './season-main-due.mjs';

const now = new Date('2027-01-02T12:00:00Z');
const run = (over) => ({ conclusion: 'success', createdAt: '2027-01-02T11:00:00Z', headSha: 'aaa', played: true, ...over });
const due = (runs, merges) => seasonMainDue({ runs, backendMergesSince: () => merges, now }).play;

describe("main's season run plays its rows once for every three backend merges", () => {
  it('plays when no earlier run on main finished with its rows played', () => {
    assert.equal(due([], 0), true);
    assert.equal(due([run({ played: false })], 0), true);
  });

  it('plays on the third backend merge since the rows last played', () => {
    assert.equal(due([run()], 3), true);
    assert.equal(due([run()], 5), true);
  });

  it('skips on the first and second backend merge within four hours', () => {
    assert.equal(due([run()], 1), false);
    assert.equal(due([run()], 2), false);
  });

  it('plays with one backend merge once four hours have passed since the rows last played', () => {
    assert.equal(due([run({ createdAt: '2027-01-02T08:00:00Z' })], 1), true);
  });

  it('skips however long it has been when no backend merge has landed since the rows last played', () => {
    assert.equal(due([run({ createdAt: '2027-01-01T06:00:00Z' })], 0), false);
  });

  it('counts from the played run, passing over a newer green run that skipped its rows', () => {
    const counted = [];
    seasonMainDue({ runs: [run({ played: false, headSha: 'bbb' }), run({ headSha: 'aaa' })], backendMergesSince: (sha) => { counted.push(sha); return 0; }, now });
    assert.deepEqual(counted, ['aaa']);
  });

  it('counts from a run that is still playing, so the merges it already holds are not counted twice', () => {
    const counted = [];
    const playing = run({ conclusion: null, headSha: 'ccc' });
    const decision = seasonMainDue({ runs: [playing, run({ headSha: 'aaa' })], backendMergesSince: (sha) => { counted.push(sha); return 1; }, now });
    assert.deepEqual(counted, ['ccc']);
    assert.equal(decision.play, false);
  });

  it('plays when the last finished run failed, with no backend merge since, so a skipped run never reports green over a red main', () => {
    for (const conclusion of ['failure', 'timed_out', 'startup_failure']) {
      assert.equal(due([run({ conclusion })], 0), true, conclusion);
    }
  });

  it('plays when the last finished run failed before any row started, and does not fall back to the green run before it', () => {
    assert.equal(due([run({ conclusion: 'failure', played: false }), run({ createdAt: '2027-01-02T10:00:00Z' })], 0), true);
  });

  it('plays when the last finished run failed even though a run started by hand is still playing', () => {
    assert.equal(due([run({ conclusion: null }), run({ conclusion: 'failure' })], 0), true);
  });

  it('plays when the only earlier run is still playing, since nothing finished says main is green', () => {
    assert.equal(due([run({ conclusion: null })], 0), true);
  });

  it('plays when the earlier runs cannot be read or the merges cannot be counted', () => {
    const unread = seasonMainDueOrPlay(() => { throw new Error('HTTP 502'); }, () => 0, { now });
    assert.equal(unread.play, true);
    assert.match(unread.reason, /HTTP 502/);
    const uncounted = seasonMainDueOrPlay(() => [run()], () => { throw new Error('bad revision'); }, { now });
    assert.equal(uncounted.play, true);
  });

  it('counts a merge the season suite covers, and not a web-app-only or documentation-only one', () => {
    assert.equal(countBackendMerges([
      ['packages/core-api/src/modules/contests/service.ts'],
      ['clients/poolmaster/src/main.tsx', 'packages/contract/display-strings/en-US.ts'],
      ['rules/ux-rules.md'],
      ['packages/shared/domain/contest-status.ts', 'clients/poolmaster/src/main.tsx'],
    ]), 2);
  });
});

describe('the commit a red season run on main is compared with', () => {
  it('is the newest green run that played its rows, passing over failed runs and green runs that skipped them', () => {
    const runs = [run({ conclusion: 'failure', headSha: 'ccc' }), run({ played: false, headSha: 'bbb' }), run({ headSha: 'aaa' }), run({ headSha: 'old' })];
    assert.equal(lastGreenPlayedSha(runs), 'aaa');
  });

  it('is nothing when no green run played its rows', () => {
    assert.equal(lastGreenPlayedSha([run({ conclusion: 'failure' }), run({ played: false })]), null);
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

  it('for now gives every head of a pull request a green season-suite check in one job that plays no rows', () => {
    const gate = read('season-gate.yml');
    assert.deepEqual(gate.on.pull_request.types, ['opened', 'synchronize', 'reopened', 'ready_for_review']);
    assert.equal(gate.on.push, undefined);
    assert.equal(gate.jobs['season-changes'].if, "${{ github.event_name != 'pull_request' }}");
    assert.equal(gate.jobs['season-suite'].if, '${{ always() }}');
    const script = gate.jobs['season-suite'].steps[0].run;
    const exit = (env) => spawnSync('bash', ['-e', '-c', script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).status;
    assert.equal(exit({ PULL_REQUEST: 'true', DRAFT: 'true', CHANGES: 'skipped', SEASON: '', ROWS: 'skipped' }), 0);
    assert.equal(exit({ PULL_REQUEST: 'true', DRAFT: 'false', CHANGES: 'skipped', SEASON: '', ROWS: 'skipped' }), 0);
  });

  it('still fails a season gate run started by hand whose rows failed or did not run when the change needs them', () => {
    const script = read('season-gate.yml').jobs['season-suite'].steps[0].run;
    const exit = (env) => spawnSync('bash', ['-e', '-c', script], { env: { PATH: process.env.PATH, PULL_REQUEST: 'false', DRAFT: 'false', ...env }, encoding: 'utf8' }).status;
    assert.equal(exit({ CHANGES: 'success', SEASON: 'true', ROWS: 'success' }), 0);
    assert.equal(exit({ CHANGES: 'success', SEASON: 'false', ROWS: 'skipped' }), 0);
    assert.notEqual(exit({ CHANGES: 'success', SEASON: 'true', ROWS: 'failure' }), 0);
    assert.notEqual(exit({ CHANGES: 'success', SEASON: 'true', ROWS: 'skipped' }), 0);
    assert.notEqual(exit({ CHANGES: 'failure', SEASON: '', ROWS: 'skipped' }), 0);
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

  it("lists the merges since the last green season run in a red run's issue", () => {
    const steps = alarm.jobs.report.steps;
    const lookup = steps.find((step) => step.id === 'green');
    assert.equal(lookup.if, "${{ github.event.workflow_run.name == 'Full-season suite' && github.event.workflow_run.conclusion != 'success' }}");
    assert.match(lookup.run, /node scripts\/season-main-due\.mjs --last-green/);
    assert.match(steps.at(-1).run, /\$\{SINCE_GREEN:\+--since-green "\$SINCE_GREEN"\}/);
  });
});
