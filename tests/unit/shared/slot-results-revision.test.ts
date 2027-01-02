import { isResultsRevisionDue, maySavedStandingsBeReplaced, savedResultsDiffer, slotsDueOf, MatchStatus, ScoringFamily, SeasonSlotStatus, type CoveredSlotRevision, type SavedResults } from '@poolmaster/shared/domain';

const revision = (contestSeasonSlotId: string, resultsRevision: number, settledResultsRevision: number | null, statusSetByHand = false): CoveredSlotRevision => ({
  contestSeasonSlotId,
  seasonSlotId: `season-${contestSeasonSlotId}`,
  resultsRevision,
  settledResultsRevision,
  statusSetByHand,
});

describe('isResultsRevisionDue', () => {
  it('is due for a slot never taken in, and for one taken in at a lower revision than the slot\'s own', () => {
    expect([isResultsRevisionDue(null, 0), isResultsRevisionDue(null, 3), isResultsRevisionDue(0, 1), isResultsRevisionDue(1, 3)]).toEqual([true, true, true, true]);
  });

  it('is not due for a slot taken in at the slot\'s revision, or at a later one read since', () => {
    expect([isResultsRevisionDue(0, 0), isResultsRevisionDue(2, 2), isResultsRevisionDue(3, 2)]).toEqual([false, false, false]);
  });
});

describe('slotsDueOf', () => {
  const slot = (contestSeasonSlotId: string, status: SeasonSlotStatus) => ({ contestSeasonSlotId, status, name: `Week ${contestSeasonSlotId}` });

  it('answers each finished slot the contest never took in or took in at a lower revision, with its revisions, keeping what the caller read of the slot', () => {
    const covered = [slot('a', SeasonSlotStatus.COMPLETED), slot('b', SeasonSlotStatus.CANCELLED), slot('c', SeasonSlotStatus.COMPLETED)];
    const revisions = [revision('a', 0, null), revision('b', 2, 1), revision('c', 1, 1)];

    expect(slotsDueOf(covered, revisions)).toEqual([
      { ...slot('a', SeasonSlotStatus.COMPLETED), ...revision('a', 0, null) },
      { ...slot('b', SeasonSlotStatus.CANCELLED), ...revision('b', 2, 1) },
    ]);
  });

  it('never answers a slot still being played, whatever its revisions say, nor one whose revisions were not read', () => {
    const covered = [slot('a', SeasonSlotStatus.IN_PROGRESS), slot('b', SeasonSlotStatus.SCHEDULED), slot('c', SeasonSlotStatus.COMPLETED)];

    expect(slotsDueOf(covered, [revision('a', 2, 1), revision('b', 0, null)])).toEqual([]);
  });
});

describe('maySavedStandingsBeReplaced', () => {
  const play = (matchStatuses: MatchStatus[], feedFinal = false) => ({ matchStatuses, feedFinal });

  it('replaces a slot\'s saved standings when its games complete it, by its scoring family\'s own rule', () => {
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0), ScoringFamily.HEAD_TO_HEAD, play([MatchStatus.COMPLETED, MatchStatus.CANCELLED]))).toBe(true);
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0), ScoringFamily.STROKE_PLAY, play([MatchStatus.IN_PROGRESS], true))).toBe(true);
  });

  it('holds a slot whose games no longer complete it: a match moved back from final, or the feed took back a tournament\'s final', () => {
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0), ScoringFamily.HEAD_TO_HEAD, play([MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS]))).toBe(false);
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0), ScoringFamily.STROKE_PLAY, play([MatchStatus.COMPLETED], false))).toBe(false);
  });

  it('replaces a slot a root admin completed by hand whatever its games say: the root admin answers for its being complete', () => {
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0, true), ScoringFamily.HEAD_TO_HEAD, play([MatchStatus.IN_PROGRESS]))).toBe(true);
  });

  it('replaces a slot with nothing played to ask: one no event plays, or one with no Matches', () => {
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0), ScoringFamily.HEAD_TO_HEAD, null)).toBe(true);
    expect(maySavedStandingsBeReplaced(revision('a', 1, 0), ScoringFamily.HEAD_TO_HEAD, play([]))).toBe(true);
  });
});

describe('savedResultsDiffer', () => {
  const standing = (key: string, overrides: Partial<SavedResults['standings'][number]> = {}) => ({ key, position: 1, displayPosition: '1', totalScore: 10, scoredPickCount: 4, correctPickCount: 3, ...overrides });
  const saved = (overrides: Partial<SavedResults> = {}): SavedResults => ({
    standings: [standing('entry-1'), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 })],
    slots: [{ contestSeasonSlotId: 'slot-1', tiebreakerActual: 37, countedGameCount: 4 }],
    ...overrides,
  });

  it('answers no difference when the same values were saved again, in any order', () => {
    const again = saved();

    expect(savedResultsDiffer(saved(), { standings: [...again.standings].reverse(), slots: again.slots })).toBe(false);
  });

  it.each<[string, SavedResults]>([
    ['a place', saved({ standings: [standing('entry-1', { position: 2 }), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 })] })],
    ['a shown place', saved({ standings: [standing('entry-1', { displayPosition: 'T1' }), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 })] })],
    ['a score', saved({ standings: [standing('entry-1', { totalScore: 9 }), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 })] })],
    ['a scored pick count', saved({ standings: [standing('entry-1', { scoredPickCount: 5 }), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 })] })],
    ['a correct pick count', saved({ standings: [standing('entry-1', { correctPickCount: null }), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 })] })],
    ['a standing removed', saved({ standings: [standing('entry-1')] })],
    ['a standing added', saved({ standings: [standing('entry-1'), standing('entry-2', { position: 2, displayPosition: '2', totalScore: 8 }), standing('entry-3', { position: 3 })] })],
    ['a slot\'s tiebreaker value', saved({ slots: [{ contestSeasonSlotId: 'slot-1', tiebreakerActual: 41, countedGameCount: 4 }] })],
    ['a slot\'s counted games', saved({ slots: [{ contestSeasonSlotId: 'slot-1', tiebreakerActual: 37, countedGameCount: 3 }] })],
  ])('answers a difference when %s changed, so its correction is told', (_what, after) => {
    expect(savedResultsDiffer(saved(), after)).toBe(true);
  });
});
