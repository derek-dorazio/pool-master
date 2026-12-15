import { expect } from '@jest/globals';
import { byeCountsAsWin, ContestType } from '@poolmaster/shared/domain';

describe('byeCountsAsWin', () => {
  it('counts a bye as a win in a contest scoring the teams an entry holds, and never in one scoring picks, where a bye is no pick', () => {
    expect(byeCountsAsWin(ContestType.RANDOM_DRAW)).toBe(true);
    expect(byeCountsAsWin(ContestType.TIERED)).toBe(true);
    expect(byeCountsAsWin(ContestType.BRACKET)).toBe(false);
    expect(byeCountsAsWin(ContestType.PICK_EM)).toBe(false);
    expect(byeCountsAsWin(ContestType.SURVIVOR)).toBe(false);
  });
});
