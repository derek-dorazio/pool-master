import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hasRunTwiceTest, readJobTypes, untestedJobTypes } from './check-job-repeat-tests.mjs';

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

describe('untestedJobTypes', () => {
  it('fails every job type with no run-twice test, with no list of types allowed to wait', () => {
    assert.deepEqual(untestedJobTypes({ types: ['A_JOB', 'B_JOB'], titlePaths: ['A_JOB > [run-twice] x'] }), ['B_JOB']);
  });
});
