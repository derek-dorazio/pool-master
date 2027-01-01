import { describe, expect, it } from '@jest/globals';
import { currentRoundNumber, MatchStatus, openingRoundNumber } from '@poolmaster/shared/domain';

describe('openingRoundNumber', () => {
  it('answers the lowest round among the games, whatever order they come in', () => {
    expect(openingRoundNumber([{ roundNumber: 3 }, { roundNumber: 2 }, { roundNumber: 4 }])).toBe(2);
  });

  it('answers round 1 for an event with no games yet', () => {
    expect(openingRoundNumber([])).toBe(1);
  });
});

describe('currentRoundNumber', () => {
  const { SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED, POSTPONED } = MatchStatus;
  const rounds = (...statuses: MatchStatus[][]) => statuses.flatMap((round, index) => round.map((status) => ({ roundNumber: index + 1, status })));

  it.each<[string, MatchStatus[][], number | null]>([
    ['the first round before any game', [[SCHEDULED, SCHEDULED], [SCHEDULED]], 1],
    ['the round with a game still to finish, though a later round has begun', [[COMPLETED, IN_PROGRESS], [IN_PROGRESS]], 1],
    ['the next round between two rounds', [[COMPLETED, COMPLETED], [SCHEDULED]], 2],
    ['the next round when the last game of a round was cancelled', [[COMPLETED, CANCELLED], [SCHEDULED]], 2],
    ['the round of a postponed game, which is still to be played', [[COMPLETED, POSTPONED], [SCHEDULED]], 1],
    ['none once every game is finished or cancelled', [[COMPLETED, CANCELLED], [COMPLETED]], null],
    ['none for no games', [], null],
  ])('answers %s', (_state, statuses, round) => {
    expect(currentRoundNumber(rounds(...statuses))).toBe(round);
  });
});
