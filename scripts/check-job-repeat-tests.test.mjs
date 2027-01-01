import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hasRunTwiceTest, readJobTypes, readTypesCommittingMoreThanOnce, typesWithoutStoppedHalfwayTest, untestedJobTypes } from './check-job-repeat-tests.mjs';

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

describe('readTypesCommittingMoreThanOnce', () => {
  const entry = (type, fact) => `  [BackgroundJobType.${type}]: {\n    code: BackgroundJobType.${type},\n${fact}  },\n`;

  it('reads the types whose definition says one try commits more than once, and no other', () => {
    const text = `export const X = {\n${entry('A_JOB', '    commitsMoreThanOnce: true,\n')}${entry('B_JOB', '    commitsMoreThanOnce: false,\n')}};\n`;
    assert.deepEqual(readTypesCommittingMoreThanOnce(text), ['A_JOB']);
  });

  it('refuses a definition that does not state the fact as a literal, so none passes unread', () => {
    const text = `export const X = {\n${entry('A_JOB', '')}};\n`;
    assert.throws(() => readTypesCommittingMoreThanOnce(text), /A_JOB's definition does not state commitsMoreThanOnce/);
  });

  it('refuses a file it finds no definition in', () => {
    assert.throws(() => readTypesCommittingMoreThanOnce('export const X = {};\n'), /No job type definitions found/);
  });
});

describe('typesWithoutStoppedHalfwayTest', () => {
  it('fails a type that commits more than once with no stopped-halfway test, a run-twice test of it not counting', () => {
    assert.deepEqual(
      typesWithoutStoppedHalfwayTest({ types: ['A_JOB', 'B_JOB'], titlePaths: ['A_JOB > [stopped-halfway] x', 'B_JOB > [run-twice] y'] }),
      ['B_JOB'],
    );
  });
});
