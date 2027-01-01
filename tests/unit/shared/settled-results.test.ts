import { expect } from '@jest/globals';
import { MatchSideOutcome, PickOutcome, settledPickResultOf, settledSideOutcome } from '@poolmaster/shared/domain';

describe('settledPickResultOf', () => {
  it('saves a decided pick\'s outcome as it is, and nothing for a pick still to be decided', () => {
    expect([PickOutcome.CORRECT, PickOutcome.BUSTED, PickOutcome.PUSH, PickOutcome.PENDING].map(settledPickResultOf)).toEqual([PickOutcome.CORRECT, PickOutcome.BUSTED, PickOutcome.PUSH, null]);
  });
});

describe('settledSideOutcome', () => {
  it.each([
    [PickOutcome.CORRECT, MatchSideOutcome.LOST, MatchSideOutcome.WON],
    [PickOutcome.BUSTED, MatchSideOutcome.WON, MatchSideOutcome.LOST],
  ])('keeps a pick settled %s when a correction since has the team %s, so it still reads %s', (pick, side, expected) => {
    expect(settledSideOutcome(pick, side)).toBe(expected);
  });

  it('tells a tie from a loss, which a settle saves alike', () => {
    expect([MatchSideOutcome.TIED, MatchSideOutcome.LOST].map((side) => settledSideOutcome(PickOutcome.BUSTED, side))).toEqual([MatchSideOutcome.TIED, MatchSideOutcome.LOST]);
  });

  it.each([PickOutcome.PENDING, PickOutcome.PUSH])('answers as the game stands for a %s pick', (pick) => {
    expect([MatchSideOutcome.WON, MatchSideOutcome.TIED].map((side) => settledSideOutcome(pick, side))).toEqual([MatchSideOutcome.WON, MatchSideOutcome.TIED]);
  });
});
