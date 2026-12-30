import { gamesOffReasonOf, MatchStatus, PredictionVoidReason } from '@poolmaster/shared/domain';

const game = (status: MatchStatus, movedToGameId: string | null = null) => ({ status, movedToGameId });

describe('gamesOffReasonOf: why none of the games a contest closed at is played (#3440)', () => {
  it.each([
    ['postponed, when its one game is', [game(MatchStatus.POSTPONED)], PredictionVoidReason.GAME_POSTPONED],
    ['moved, when its one game is played in another slot now', [game(MatchStatus.SCHEDULED, 'week-9-g1')], PredictionVoidReason.GAME_MOVED],
    ['postponed, when one is postponed and the other moved', [game(MatchStatus.SCHEDULED, 'week-9-g1'), game(MatchStatus.POSTPONED)], PredictionVoidReason.GAME_POSTPONED],
    ['postponed, when one is postponed and the other cancelled, which is not played either', [game(MatchStatus.CANCELLED), game(MatchStatus.POSTPONED)], PredictionVoidReason.GAME_POSTPONED],
  ])('answers %s', (_answer, games, reason) => {
    expect(gamesOffReasonOf(games)).toBe(reason);
  });

  it.each([MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED])('answers no reason while one of the games is still %s in its slot, whatever the others are', (status) => {
    expect(gamesOffReasonOf([game(MatchStatus.POSTPONED), game(status)])).toBeNull();
  });

  it('answers no reason for no games, nor for a cancelled one alone, whose picks the feed\'s void rule does not cover', () => {
    expect([gamesOffReasonOf([]), gamesOffReasonOf([game(MatchStatus.CANCELLED)])]).toEqual([null, null]);
  });
});
