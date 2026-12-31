import { expect } from '@jest/globals';
import { SlotKind } from '@poolmaster/contract';
import {
  findThinPlayoffTier,
  PLAYOFF_TIER_TEAMS_MIN,
  PlatformTierProfileLastTier,
  TierProfileType,
  type EqualGroupsLayout,
  type PlayoffFieldSeat,
  type TierLayout,
} from '@poolmaster/shared/domain';

// The rule that no tier of a team playoff holds fewer than four teams (#4367), read off the seats
// the league's published bracket states.

/** Three tiers of seeds: 1 to `first`, up to `second`, and the rest. */
function seedTiers(first: number, second: number): TierLayout {
  return {
    type: TierProfileType.RANGES,
    ranges: [{ tierNumber: 1, fromValue: 1, toValue: first }, { tierNumber: 2, fromValue: first + 1, toValue: second }, { tierNumber: 3, fromValue: second + 1, toValue: null }],
  };
}

/** Each group's seeds 1 to `count`, one seat each. */
function conferences(groups: readonly string[], count: number): PlayoffFieldSeat[] {
  return groups.flatMap((seedGroupId) => Array.from({ length: count }, (_, index) => ({ slotKind: SlotKind.ROUND_OF_16, seedGroupId, seed: index + 1 })));
}

function equalGroups(tierCount: number, tierSize: number): EqualGroupsLayout {
  return { type: TierProfileType.EQUAL_GROUPS, tierCount, tierSize, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null };
}

describe('findThinPlayoffTier', () => {
  it('holds a playoff tier to at least four teams', () => {
    expect(PLAYOFF_TIER_TEAMS_MIN).toBe(4);
  });

  it.each([
    ['two conferences of seven', 7],
    ['two conferences of eight', 8],
  ])('finds no thin tier in %s tiered as seeds 1 and 2, 3 and 4, and the rest', (_field, count) => {
    expect(findThinPlayoffTier(seedTiers(2, 4), conferences(['one', 'two'], count))).toBeNull();
  });

  it('names the first thin tier and its team count: tier 1 with two teams when it is the 1 seeds of two conferences', () => {
    expect(findThinPlayoffTier(seedTiers(1, 4), conferences(['one', 'two'], 7))).toEqual({ tierNumber: 1, teamCount: 2 });
  });

  it('names a later tier when the first holds enough, even one that would hold no team', () => {
    expect(findThinPlayoffTier(seedTiers(2, 4), conferences(['one', 'two'], 5))).toEqual({ tierNumber: 3, teamCount: 2 });
    expect(findThinPlayoffTier(seedTiers(2, 4), conferences(['one', 'two'], 4))).toEqual({ tierNumber: 3, teamCount: 0 });
  });

  it('counts a seed of a group once though a play-in seat and a main-round seat both name it', () => {
    const field = conferences(['one', 'two'], 5);
    const playIns = ['one', 'two'].map((seedGroupId) => ({ slotKind: SlotKind.PLAY_IN, seedGroupId, seed: 5 }));

    expect(findThinPlayoffTier(seedTiers(2, 4), [...field, ...playIns])).toEqual({ tierNumber: 3, teamCount: 2 });
  });

  it('counts each seat whose group the Season sets as a team of its own, though they share a seed', () => {
    const field = conferences(['one', 'two', 'three', 'four'], 2);
    const thirds = Array.from({ length: 4 }, () => ({ slotKind: SlotKind.ROUND_OF_16, seedGroupId: null, seed: 3 }));
    const byFinish: TierLayout = { type: TierProfileType.RANGES, ranges: [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: 2 }, { tierNumber: 3, fromValue: 3, toValue: null }] };

    expect(findThinPlayoffTier(byFinish, [...field, ...thirds])).toBeNull();
    expect(findThinPlayoffTier(byFinish, [...field, ...thirds.slice(1)])).toEqual({ tierNumber: 3, teamCount: 3 });
  });

  it('counts an unseeded main-round seat and leaves out an unseeded play-in seat, whose match\'s winner fills a seat already counted', () => {
    const unseeded = (slotKind: SlotKind, count: number) => Array.from({ length: count }, () => ({ slotKind, seedGroupId: null, seed: null }));

    expect(findThinPlayoffTier(equalGroups(2, 4), unseeded(SlotKind.QUARTERFINAL, 8))).toBeNull();
    expect(findThinPlayoffTier(equalGroups(2, 4), [...unseeded(SlotKind.QUARTERFINAL, 7), ...unseeded(SlotKind.PLAY_IN, 2)])).toEqual({ tierNumber: 2, teamCount: 3 });
  });

  it('judges an equal-groups profile by the same rule: twelve teams fill three tiers of four and leave six tiers of two thin', () => {
    const field = conferences(['one', 'two'], 6);

    expect(findThinPlayoffTier(equalGroups(3, 4), field)).toBeNull();
    expect(findThinPlayoffTier(equalGroups(6, 2), field)).toEqual({ tierNumber: 1, teamCount: 2 });
  });

  it('finds nothing to judge in a competition with no seats, whose field only its draw states', () => {
    expect(findThinPlayoffTier(seedTiers(1, 4), [])).toBeNull();
  });
});
