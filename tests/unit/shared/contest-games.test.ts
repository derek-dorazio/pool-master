import { PeriodUnit, SeriesFormat, canMatchEndTied, contestGamesOf, type GamesSlot } from '@poolmaster/shared/domain';

/** A slot of single games of four quarters that always end with a winner, unless said otherwise. */
const slot = (facts: Partial<GamesSlot> = {}): GamesSlot => ({
  seriesFormat: SeriesFormat.SINGLE_GAME,
  canEndTied: false,
  periods: { unit: PeriodUnit.QUARTER, count: 4 },
  ...facts,
});

describe('canMatchEndTied', () => {
  it('lets a single game finish level where its slot\'s games can, and never a match of more games, whatever each game can do', () => {
    expect(canMatchEndTied(slot({ canEndTied: true }))).toBe(true);
    expect(canMatchEndTied(slot())).toBe(false);
    expect(canMatchEndTied(slot({ canEndTied: true, seriesFormat: SeriesFormat.BEST_OF }))).toBe(false);
    expect(canMatchEndTied(slot({ canEndTied: true, seriesFormat: SeriesFormat.AGGREGATE }))).toBe(false);
  });
});

describe('contestGamesOf', () => {
  it('says a contest\'s games can finish level when any one slot it covers can, so members are told the rule', () => {
    expect(contestGamesOf([slot(), slot({ canEndTied: true })]).canEndTied).toBe(true);
    expect(contestGamesOf([slot(), slot()]).canEndTied).toBe(false);
  });

  it('gives the periods every covered slot shares, and none where they differ, keep none or there is no slot', () => {
    const halves = slot({ periods: { unit: PeriodUnit.HALF, count: 2 } });

    expect(contestGamesOf([halves, halves]).periods).toEqual({ unit: PeriodUnit.HALF, count: 2 });
    expect(contestGamesOf([slot(), halves]).periods).toBeNull();
    expect(contestGamesOf([slot({ periods: null }), slot()]).periods).toBeNull();
    expect(contestGamesOf([slot(), slot({ periods: null })]).periods).toBeNull();
    expect(contestGamesOf([])).toEqual({ canEndTied: false, periods: null });
  });
});
