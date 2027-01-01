import { expect } from '@jest/globals';
import { byeCountsAsWin, ContestType } from '@poolmaster/shared/domain';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

describe('byeCountsAsWin', () => {
  it('counts a bye as a win in a contest scoring the teams an entry holds, and never in one scoring picks, where a bye is no pick', () => {
    expect(byeCountsAsWin(typeDefinitionOf(ContestType.RANDOM_DRAW))).toBe(true);
    expect(byeCountsAsWin(typeDefinitionOf(ContestType.TIERED))).toBe(true);
    expect(byeCountsAsWin(typeDefinitionOf(ContestType.BRACKET))).toBe(false);
    expect(byeCountsAsWin(typeDefinitionOf(ContestType.PICK_EM))).toBe(false);
    expect(byeCountsAsWin(typeDefinitionOf(ContestType.SURVIVOR))).toBe(false);
  });
});
