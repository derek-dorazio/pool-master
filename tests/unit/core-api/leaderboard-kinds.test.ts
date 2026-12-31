import { describe, expect, it } from '@jest/globals';
import { ContestType } from '@poolmaster/shared/domain';
import { LeaderboardKind } from '@poolmaster/contract';
import { leaderboardKindOf, nextStartAfter } from '../../../packages/core-api/src/modules/contests/leaderboard-kinds';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

describe('nextStartAfter', () => {
  const now = new Date('2026-11-08T18:00:00.000Z');
  const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

  it('is the soonest start still to come, skipping those already past and those with no date', () => {
    expect(nextStartAfter(now, [at(-48), at(72), at(-1), null, at(5)]))
      .toEqual(at(5));
  });

  it('is null once everything has started, so only a write changes the board', () => {
    expect(nextStartAfter(now, [at(-48), now])).toBeNull();
  });
});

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
