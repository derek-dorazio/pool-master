import { ProviderGameState } from '../../../../packages/shared/domain';
import { feedPeriodScores } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/period-scores';

/** A game's periods as an endpoint sends them, read by the one rule every mapping shares (#2476). */
describe('feedPeriodScores', () => {
  const halves = [{ home: 30, away: 28 }, { home: 12, away: 15 }];

  it('says nothing of a game before it starts, or of one whose feed sends no period\'s points', () => {
    expect(feedPeriodScores({ state: ProviderGameState.SCHEDULED, currentPeriod: 0, regular: halves, overtime: [] })).toEqual({});
    expect(feedPeriodScores({ state: ProviderGameState.FINAL, regular: [{ home: null, away: null }], overtime: [] })).toEqual({});
  });

  it('reads a final game\'s period of play with a side the feed sends no points for as 0 for that side, every period of play being played', () => {
    expect(feedPeriodScores({ state: ProviderGameState.FINAL, regular: [{ home: 30, away: null }, { home: null, away: null }, { home: 12, away: undefined }], overtime: [] }).periodScores)
      .toEqual([
        { kind: 'REGULAR', periodNumber: 1, home: 30, away: 0 },
        { kind: 'REGULAR', periodNumber: 2, home: 0, away: 0 },
        { kind: 'REGULAR', periodNumber: 3, home: 12, away: 0 },
      ]);
  });

  it('takes a final game\'s overtime only where the feed sends a side\'s points in it, reading the other side as 0, and never makes up an overtime the feed says nothing of', () => {
    expect(feedPeriodScores({ state: ProviderGameState.FINAL, regular: halves, overtime: [{ home: 3, away: null }] }).periodScores?.at(-1))
      .toEqual({ kind: 'OVERTIME', periodNumber: 1, home: 3, away: 0 });
    expect(feedPeriodScores({ state: ProviderGameState.FINAL, regular: halves, overtime: [{ home: null, away: undefined }] }).periodScores).toHaveLength(2);
  });

  it('takes no period of a game in play that has a side with no points sent, since only a final game says a missing side scored nothing', () => {
    expect(feedPeriodScores({ state: ProviderGameState.IN_PROGRESS, currentPeriod: 3, regular: [{ home: 30, away: 28 }, { home: 12, away: null }], overtime: [] }).periodScores)
      .toEqual([{ kind: 'REGULAR', periodNumber: 1, home: 30, away: 28 }]);
  });

  it('takes an overtime of a game with a period in play only once the game reached it, counting on from the last period of play', () => {
    const overtime = [{ home: 0, away: 0 }];
    expect(feedPeriodScores({ state: ProviderGameState.FINAL, currentPeriod: 2, regular: halves, overtime }).periodScores).toHaveLength(2);
    expect(feedPeriodScores({ state: ProviderGameState.IN_PROGRESS, currentPeriod: 3, regular: halves, overtime }).periodScores).toHaveLength(2);
    expect(feedPeriodScores({ state: ProviderGameState.IN_PROGRESS, currentPeriod: 4, regular: halves, overtime }).periodScores?.at(-1))
      .toEqual({ kind: 'OVERTIME', periodNumber: 1, home: 0, away: 0 });
  });

  it('takes no period of a game in play whose endpoint names no period in play, and every period once it is FINAL', () => {
    expect(feedPeriodScores({ state: ProviderGameState.IN_PROGRESS, regular: halves, overtime: [] })).toEqual({});
    expect(feedPeriodScores({ state: ProviderGameState.FINAL, regular: halves, overtime: [] }).periodScores).toHaveLength(2);
  });
});
