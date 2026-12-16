import { describe, expect, it } from '@jest/globals';
import { openingRoundNumber } from '@poolmaster/shared/domain';

describe('openingRoundNumber', () => {
  it('answers the lowest round among the games, whatever order they come in', () => {
    expect(openingRoundNumber([{ roundNumber: 3 }, { roundNumber: 2 }, { roundNumber: 4 }])).toBe(2);
  });

  it('answers round 1 for an event with no games yet', () => {
    expect(openingRoundNumber([])).toBe(1);
  });
});
