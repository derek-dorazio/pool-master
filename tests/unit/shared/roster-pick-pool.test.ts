/**
 * Where an entry's roster picks live (#3075): one answer from the contest's coverage mode, read by
 * the selection room, the draw and the pick writer alike.
 */
import { expect } from '@jest/globals';
import { RosterPickPool, rosterPickPoolOf } from '@poolmaster/shared/db';
import { TemplateCoverageMode } from '@poolmaster/shared/domain';

describe('rosterPickPoolOf', () => {
  it('keeps a whole-Season contest\'s picks as Season teams', () => {
    expect(rosterPickPoolOf(TemplateCoverageMode.SEASON)).toBe(RosterPickPool.SEASON_TEAMS);
  });

  it.each([TemplateCoverageMode.ONE_SLOT, TemplateCoverageMode.ALL_LISTED, TemplateCoverageMode.FROM_SLOT, null])(
    'keeps a %s contest\'s picks as event field rows, as it does for a contest type that never covers a Season (null)',
    (coverageMode) => {
      expect(rosterPickPoolOf(coverageMode)).toBe(RosterPickPool.EVENT_FIELD);
    },
  );
});
