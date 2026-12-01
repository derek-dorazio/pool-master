import { describe, expect, it } from 'vitest';
import { describeRatingWindow, ratingProfileWords } from './rating-profile-format';

describe('the rating profile words', () => {
  it('words a window by its games, naming the lowest dropped only when any are, and one game in the singular', () => {
    expect(describeRatingWindow({ gamesCounted: 4, lowestDropped: 1 })).toBe('Last 4 games, lowest 1 dropped');
    expect(describeRatingWindow({ gamesCounted: 6, lowestDropped: 0 })).toBe('Last 6 games');
    expect(describeRatingWindow({ gamesCounted: 1, lowestDropped: 0 })).toBe('Last 1 game');
  });

  it('names a seeded profile by the words its code has, and one with none by its code', () => {
    expect(ratingProfileWords({ code: 'STANDARD' }).name).toBe('Standard');
    expect(ratingProfileWords({ code: 'UNSEEDED' }).name).toBe('UNSEEDED');
  });
});
