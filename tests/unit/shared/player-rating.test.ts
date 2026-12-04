import { playerRating, ratingWindowSeasonIds, type RatingProfileNumbers } from '../../../packages/shared/domain/player-rating';

/** The seeded profile's numbers: the last 4 Games, the lowest 1 dropped, a short history filled at the full baseline. */
const STANDARD: RatingProfileNumbers = { gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 };

describe('playerRating', () => {
  it('averages a full history of the team\'s last 4 Games after dropping the lowest', () => {
    expect(playerRating({ scores: [20, 12, 30, 16], baselineRating: 18, profile: STANDARD })).toBe(22);
  });

  it('counts a Game the player did not play as 0, which is then the value dropped', () => {
    expect(playerRating({ scores: [24, 0, 18, 12], baselineRating: 18, profile: STANDARD })).toBe(18);
  });

  it('looks only at the window\'s Games, the newest first, and ignores older ones', () => {
    expect(playerRating({ scores: [10, 10, 10, 10, 50], baselineRating: 18, profile: STANDARD })).toBe(10);
  });

  it('fills a short history with the position\'s baseline, so a rookie with one Game blends toward it', () => {
    // 6, then three Games at the QB baseline 18: drop the 6, average 18.
    expect(playerRating({ scores: [6], baselineRating: 18, profile: STANDARD })).toBe(18);
    // 30 and 24, two baselines of 18: drop one 18, average (30 + 24 + 18) / 3.
    expect(playerRating({ scores: [30, 24], baselineRating: 18, profile: STANDARD })).toBe(24);
  });

  it('rates a team with no Games yet at the baseline', () => {
    expect(playerRating({ scores: [], baselineRating: 11, profile: STANDARD })).toBe(11);
  });

  it('takes every number from the profile: the window, how many are dropped and how much of the baseline fills', () => {
    expect(playerRating({ scores: [9, 3, 6], baselineRating: 10, profile: { gamesCounted: 3, lowestDropped: 0, baselineFillPercent: 100 } })).toBe(6);
    expect(playerRating({ scores: [9, 3, 6, 12], baselineRating: 10, profile: { gamesCounted: 4, lowestDropped: 2, baselineFillPercent: 100 } })).toBe(10.5);
    expect(playerRating({ scores: [20], baselineRating: 10, profile: { gamesCounted: 3, lowestDropped: 0, baselineFillPercent: 50 } })).toBe(10);
  });

  it('keeps at least one value, however many the profile drops', () => {
    expect(playerRating({ scores: [7, 9], baselineRating: 0, profile: { gamesCounted: 2, lowestDropped: 5, baselineFillPercent: 100 } })).toBe(9);
  });

  it('keeps a rating to two decimal places, so the stored value reads back equal and an unchanged rating is not written again', () => {
    expect(playerRating({ scores: [0, 12, 10, 10], baselineRating: 10, profile: STANDARD })).toBe(10.67);
    expect(playerRating({ scores: [1, 1, 2, 3], baselineRating: 10, profile: STANDARD })).toBe(2);
  });
});

describe('ratingWindowSeasonIds', () => {
  const seasons = [{ id: '2028' }, { id: '2027' }, { id: '2026' }, { id: '2025' }];

  it('reaches the current Season and the one before it, never a later Season or one further back', () => {
    expect(ratingWindowSeasonIds(seasons, '2027')).toEqual(['2027', '2026']);
  });

  it('reaches the current Season alone when the league has none before it', () => {
    expect(ratingWindowSeasonIds(seasons, '2025')).toEqual(['2025']);
  });

  it('reaches no Season when the current one is not among the league\'s', () => {
    expect(ratingWindowSeasonIds(seasons, 'other')).toEqual([]);
  });
});
