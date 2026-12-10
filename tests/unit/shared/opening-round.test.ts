import { describe, expect, it } from '@jest/globals';
import { laterBracketFirstRound, openingRoundNumber } from '@poolmaster/shared/domain';

describe('openingRoundNumber', () => {
  it('answers the lowest round among the games, whatever order they come in', () => {
    expect(openingRoundNumber([{ roundNumber: 3 }, { roundNumber: 2 }, { roundNumber: 4 }])).toBe(2);
  });

  it('answers round 1 for an event with no games yet', () => {
    expect(openingRoundNumber([])).toBe(1);
  });
});

describe('laterBracketFirstRound', () => {
  it('answers a second-chance bracket\'s first round, which starts after the event\'s opening round', () => {
    expect(laterBracketFirstRound([{ roundNumber: 5 }, { roundNumber: 4 }], 1)).toBe(4);
  });

  it('answers null for a bracket that starts with the event, and for one with no games', () => {
    expect(laterBracketFirstRound([{ roundNumber: 2 }, { roundNumber: 1 }], 1)).toBeNull();
    expect(laterBracketFirstRound([{ roundNumber: 2 }], 2)).toBeNull();
    expect(laterBracketFirstRound([], 1)).toBeNull();
  });
});
