import { describe, expect, it } from '@jest/globals';
import { ContestType } from '@poolmaster/shared/domain';
import { LeaderboardKind } from '@poolmaster/contract';
import { leaderboardKindOf } from '../../../packages/core-api/src/modules/contests/leaderboard-kinds';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

describe('leaderboardKindOf', () => {
  it('stores lineup contests as the roster board, each prediction format as its own, and squares as none', () => {
    expect(Object.fromEntries(Object.values(ContestType).map((contestType) => [contestType, leaderboardKindOf({ typeDefinition: typeDefinitionOf(contestType) })]))).toEqual({
      [ContestType.TIERED]: LeaderboardKind.ROSTER,
      [ContestType.BUDGET_PICK]: LeaderboardKind.ROSTER,
      [ContestType.RANDOM_DRAW]: LeaderboardKind.ROSTER,
      [ContestType.CLUTCH_CARD]: LeaderboardKind.ROSTER,
      [ContestType.BRACKET]: LeaderboardKind.BRACKET,
      [ContestType.PICK_EM]: LeaderboardKind.PICK_EM,
      [ContestType.SURVIVOR]: LeaderboardKind.SURVIVOR,
      [ContestType.SQUARES]: null,
    });
  });
});
