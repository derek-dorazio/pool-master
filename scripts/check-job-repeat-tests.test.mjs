import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkJobRepeatTests, hasRunTwiceTest, readJobTypes } from './check-job-repeat-tests.mjs';

describe('readJobTypes', () => {
  it('reads every BackgroundJobType value', () => {
    const text = "export const BackgroundJobType = {\n  /** a */\n  SETTLE_CONTEST: 'SETTLE_CONTEST',\n  SETTLE_GAME_CONTEST: 'SETTLE_GAME_CONTEST',\n} as const;\n";
    assert.deepEqual(readJobTypes(text), ['SETTLE_CONTEST', 'SETTLE_GAME_CONTEST']);
  });
});

describe('hasRunTwiceTest', () => {
  it('counts a test whose title path names the type and carries [run-twice]', () => {
    assert.equal(hasRunTwiceTest('SETTLE_CONTEST', ['SETTLE_CONTEST job > [run-twice] a second run settles nothing more']), true);
  });

  it('does not count a test naming a longer type that contains this one', () => {
    assert.equal(hasRunTwiceTest('SETTLE_CONTEST', ['RESETTLE_CONTEST_X > [run-twice] a second run changes nothing']), false);
    assert.equal(hasRunTwiceTest('SETTLE_GAME_CONTEST', ['SETTLE_GAME_CONTESTS > [run-twice] queues nothing twice']), false);
  });

  it('does not count a test of the type without the run-twice tag', () => {
    assert.equal(hasRunTwiceTest('SETTLE_CONTEST', ['SETTLE_CONTEST job > settles the contest']), false);
  });
});

describe('checkJobRepeatTests', () => {
  it('fails a job type with no run-twice test that the baseline does not list', () => {
    const result = checkJobRepeatTests({ types: ['A_JOB', 'B_JOB'], titlePaths: ['A_JOB > [run-twice] x'], baseline: {} });
    assert.deepEqual(result.untestedNew, ['B_JOB']);
  });

  it('fails a baseline entry once its type has the test, so the baseline only shrinks', () => {
    const result = checkJobRepeatTests({ types: ['A_JOB'], titlePaths: ['A_JOB > [run-twice] x'], baseline: { A_JOB: 'x' } });
    assert.deepEqual(result.nowTested, ['A_JOB']);
  });

  it('fails a baseline entry that is no longer a job type', () => {
    const result = checkJobRepeatTests({ types: [], titlePaths: [], baseline: { OLD_JOB: 'x' } });
    assert.deepEqual(result.gone, ['OLD_JOB']);
  });
});
