import { expect } from '@jest/globals';
import {
  AllRemainingGroupsLayoutSchema,
  CappedGroupsLayoutSchema,
  SlotTierLayoutSchema,
  slotTierLayoutOf,
  ownGroupsOf,
  slotLayoutOf,
  tiersOfCount,
  type PlatformTierProfile,
  type SlotOwnGroups,
  FieldOrderBasis,
  PlatformTierProfileLastTier,
  TierProfileType,
  TierSpread,
  findTierLayoutProblem,
  placeByLayout,
  tierCountOf,
  type EqualGroupsLayout,
  type TierProfileValues,
  type TierRange,
} from '@poolmaster/shared/domain';

// The tier layout a sport league's profile names (#1844), and how it places an ordered field:
// fixed-size tiers once the field reaches the last tier, the last taking everyone left or at most
// its cap, and an even spread, larger tiers first, for a field too small or an event whose tier
// count an admin changed.

const SIX_OF_TEN: EqualGroupsLayout = { type: TierProfileType.EQUAL_GROUPS, tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };
const SIX_OF_TEN_CAPPED: EqualGroupsLayout = { ...SIX_OF_TEN, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 15 };

/** A slot's own groups (#3289): tiers of eight, the last taking at most eight. */
const CAPPED_EIGHTS: SlotOwnGroups = { tierSize: 8, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 8 };

const PROFILE_ID = '00000000-0000-4000-8000-0000000000a1';

const ODDS_FIRST = [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING];

function range(tierNumber: number, fromValue: number, toValue: number | null): TierRange {
  return { tierNumber, fromValue, toValue };
}

/** The NFL's playoff seed profile (#2160): tier 1 is seed 1, tier 2 seeds 2 to 4, tier 3 seed 5 on. */
const SEED_RANGES = {
  type: TierProfileType.RANGES,
  sources: [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING],
  ranges: [range(1, 1, 1), range(2, 2, 4), range(3, 5, null)],
} satisfies TierProfileValues;

/** A field of `size` places with no first-source value: an equal-groups layout places by order alone. */
const unvalued = (size: number) => Array.from({ length: size }, () => null);

/** Each value's tier in a RANGES layout of `ranges` (`placeByLayout`). */
const inRanges = (ranges: TierRange[], tierCount: number, values: ReadonlyArray<number | null | undefined>) =>
  placeByLayout({ type: TierProfileType.RANGES, ranges }, tierCount, values).tierIndexes;

/** How many places land in each of `tierCount` tiers, and how many in none. */
function sizes(tierIndexes: ReadonlyArray<number | null>, tierCount: number) {
  const inTier = Array.from({ length: tierCount }, (_, tier) => tierIndexes.filter((index) => index === tier).length);
  return { inTier, inNone: tierIndexes.filter((index) => index === null).length };
}

describe('placeByLayout, equal groups — a field in its league\'s tier layout', () => {
  it('fills each tier but the last with the profile\'s size and puts everyone left in the last when it takes all remaining: 72 golfers is 10 ×5 and 22', () => {
    const { tierIndexes, spread, tierSize } = placeByLayout(SIX_OF_TEN, 6, unvalued(72));

    expect(sizes(tierIndexes, 6)).toEqual({ inTier: [10, 10, 10, 10, 10, 22], inNone: 0 });
    expect([spread, tierSize]).toEqual(['FIXED_SIZE', 10]);
  });

  it('stops a capped last tier at its maximum and leaves everyone beyond it in no tier: 72 golfers capped at 15 is 10 ×5, 15 and 7 unplaced', () => {
    const { tierIndexes } = placeByLayout(SIX_OF_TEN_CAPPED, 6, unvalued(72));

    expect(sizes(tierIndexes, 6)).toEqual({ inTier: [10, 10, 10, 10, 10, 15], inNone: 7 });
    // The field's order holds: the unplaced are the last seven, not a scattering.
    expect(tierIndexes.slice(65)).toEqual([null, null, null, null, null, null, null]);
    expect(tierIndexes[64]).toBe(5);
  });

  it('leaves no one out of a capped last tier the field doesn\'t reach its cap of: 60 golfers capped at 15 is 10 each', () => {
    expect(sizes(placeByLayout(SIX_OF_TEN_CAPPED, 6, unvalued(60)).tierIndexes, 6)).toEqual({ inTier: [10, 10, 10, 10, 10, 10], inNone: 0 });
  });

  it('spreads a field too small to reach the last tier evenly, larger tiers first, whatever the last tier takes: 33 golfers is 6,6,6,5,5,5', () => {
    for (const layout of [SIX_OF_TEN, SIX_OF_TEN_CAPPED]) {
      const { tierIndexes, spread, tierSize } = placeByLayout(layout, 6, unvalued(33));

      expect(sizes(tierIndexes, 6)).toEqual({ inTier: [6, 6, 6, 5, 5, 5], inNone: 0 });
      expect([spread, tierSize]).toEqual(['EVEN', null]);
    }
  });

  it('keeps the fixed layout for a field of one more than the tiers before the last hold: 51 golfers is 10 ×5 and 1', () => {
    expect(sizes(placeByLayout(SIX_OF_TEN, 6, unvalued(51)).tierIndexes, 6).inTier).toEqual([10, 10, 10, 10, 10, 1]);
    expect(placeByLayout(SIX_OF_TEN, 6, unvalued(50)).spread).toBe('EVEN');
  });

  it('spreads evenly over an event whose tier count an admin changed from the profile\'s: 72 golfers on four tiers is 18 each', () => {
    const { tierIndexes, spread } = placeByLayout(SIX_OF_TEN, 4, unvalued(72));

    expect(sizes(tierIndexes, 4).inTier).toEqual([18, 18, 18, 18]);
    expect(spread).toBe('EVEN');
  });

  it('holds a slot\'s own tier size however few are in the field, where a profile\'s gives way to an even spread, the slot\'s own cap still holding the last tier', () => {
    expect(sizes(placeByLayout(slotLayoutOf(SIX_OF_TEN, { tierSize: 8, lastTier: PlatformTierProfileLastTier.ALL_REMAINING }), 4, unvalued(22)).tierIndexes, 4).inTier).toEqual([8, 8, 6, 0]);
    const capped = placeByLayout(slotLayoutOf(SIX_OF_TEN, { tierSize: 5, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 15 }), 6, unvalued(72));

    expect(sizes(capped.tierIndexes, 6)).toEqual({ inTier: [5, 5, 5, 5, 5, 15], inNone: 32 });
    expect([capped.spread, capped.tierSize]).toEqual(['FIXED_SIZE', 5]);
  });

  it('places no one for an empty field, and leaves trailing tiers empty for a field smaller than the tier count', () => {
    expect(placeByLayout(SIX_OF_TEN, 6, unvalued(0)).tierIndexes).toEqual([]);
    expect(sizes(placeByLayout(SIX_OF_TEN, 6, unvalued(4)).tierIndexes, 6).inTier).toEqual([1, 1, 1, 1, 0, 0]);
  });
});

describe('findTierLayoutProblem — a tier layout\'s values agree', () => {
  it.each([
    ['takes everyone left with no cap', SIX_OF_TEN, null],
    ['caps the last tier at a maximum', SIX_OF_TEN_CAPPED, null],
  ])('answers a layout that %s with %j, naming the value it is about', (_case, layout, problem) => {
    expect(findTierLayoutProblem({ ...layout, sources: ODDS_FIRST })).toEqual(problem);
  });

  it.each([
    ['takes seed 1, seeds 2 to 4 and the rest, by seed first', SEED_RANGES, null],
    ['orders by odds first, which no range holds', { ...SEED_RANGES, sources: ODDS_FIRST }, { field: 'sources', problem: 'Ranges are seeds or ranks, so a ranges profile orders by seed or rank first.' }],
    ['orders by player rating first, which no range holds', { ...SEED_RANGES, sources: [FieldOrderBasis.RATING, FieldOrderBasis.SEED] }, { field: 'sources', problem: 'Ranges are seeds or ranks, so a ranges profile orders by seed or rank first.' }],
    ['lists its tiers out of order', { ...SEED_RANGES, ranges: [SEED_RANGES.ranges[1], SEED_RANGES.ranges[0], SEED_RANGES.ranges[2]] }, { field: 'ranges', problem: 'List the ranges by tier, from tier 1, one each.' }],
    ['ends a range before it starts', { ...SEED_RANGES, ranges: [range(1, 3, 1), range(2, 4, 4), range(3, 5, null)] }, { field: 'ranges', problem: 'Tier 1\'s range ends before it starts.' }],
    ['leaves a gap between two tiers', { ...SEED_RANGES, ranges: [range(1, 1, 1), range(2, 3, 4), range(3, 5, null)] }, { field: 'ranges', problem: 'Tier 2 must start right after tier 1 ends, with no gap or overlap.' }],
    ['overlaps two tiers', { ...SEED_RANGES, ranges: [range(1, 1, 2), range(2, 2, 4), range(3, 5, null)] }, { field: 'ranges', problem: 'Tier 2 must start right after tier 1 ends, with no gap or overlap.' }],
    ['leaves a tier before the last open-ended', { ...SEED_RANGES, ranges: [range(1, 1, null), range(2, 2, 4)] }, { field: 'ranges', problem: 'Only the last tier can take everyone from its first value on.' }],
  ])('answers a ranges layout that %s with %j, naming the value it is about', (_case, values, problem) => {
    expect(findTierLayoutProblem(values)).toEqual(problem);
  });
});

describe('placeByLayout, ranges — each participant in the tier whose range holds its value, not its place in the order', () => {
  it('puts a 14-team, two-conference playoff field in seed tiers: both 1 seeds in tier 1, six in tier 2, six in tier 3', () => {
    // Each conference seeds 1 to 7, so each seed is held by two teams.
    const seeds = [1, 2, 3, 4, 5, 6, 7].flatMap((seed) => [seed, seed]);

    const tiers = inRanges(SEED_RANGES.ranges, 3, seeds);

    expect(sizes(tiers, 3)).toEqual({ inTier: [2, 6, 6], inNone: 0 });
  });

  it('places by value whatever the order: two 1 seeds both land in tier 1 though one is listed last', () => {
    expect(inRanges(SEED_RANGES.ranges, 3, [1, 2, 5, 1])).toEqual([0, 1, 2, 0]);
  });

  it('leaves a participant with no value, or a value no range holds, in no tier', () => {
    const fromTwo = [range(1, 2, 4), range(2, 5, null)];

    expect(inRanges(fromTwo, 2, [null, 1, undefined, 3])).toEqual([null, null, null, 0]);
  });

  it('puts a range beyond an event\'s tier count in its last tier, when an admin left the event fewer tiers', () => {
    expect(inRanges(SEED_RANGES.ranges, 2, [1, 3, 7])).toEqual([0, 1, 1]);
  });

  it('counts a ranges layout\'s tiers by its ranges and an equal-groups layout\'s by its tier count', () => {
    expect(tierCountOf(SEED_RANGES)).toBe(3);
    expect(tierCountOf(SIX_OF_TEN)).toBe(6);
  });
});

describe('the equal-groups layout schemas and SlotTierLayoutSchema', () => {
  it('refuses a layout of no tiers, more than twenty, or tiers of no one', () => {
    expect(AllRemainingGroupsLayoutSchema.safeParse({ ...SIX_OF_TEN, tierCount: 0 }).success).toBe(false);
    expect(AllRemainingGroupsLayoutSchema.safeParse({ ...SIX_OF_TEN, tierCount: 21 }).success).toBe(false);
    expect(AllRemainingGroupsLayoutSchema.safeParse({ ...SIX_OF_TEN, tierSize: 0 }).success).toBe(false);
    expect(AllRemainingGroupsLayoutSchema.safeParse(SIX_OF_TEN).success).toBe(true);
  });

  it('takes a capped last tier only with the most it holds', () => {
    expect(CappedGroupsLayoutSchema.safeParse(SIX_OF_TEN_CAPPED).success).toBe(true);
    expect(CappedGroupsLayoutSchema.safeParse({ ...SIX_OF_TEN_CAPPED, lastTierMax: null }).success).toBe(false);
    expect(CappedGroupsLayoutSchema.safeParse({ ...SIX_OF_TEN_CAPPED, lastTierMax: undefined }).success).toBe(false);
  });

  it('reads back a slot\'s recorded layout with the profile it came from, by id', () => {
    const recorded = { platformTierProfileId: PROFILE_ID, type: TierProfileType.EQUAL_GROUPS, ...CAPPED_EIGHTS, spread: TierSpread.FIXED_SIZE };

    expect(SlotTierLayoutSchema.parse(recorded)).toEqual(recorded);
  });

  it('refuses a slot\'s recorded layout that names its profile by name rather than id', () => {
    expect(SlotTierLayoutSchema.safeParse({ profileName: '6 tiers of 10', ...SIX_OF_TEN }).success).toBe(false);
  });

  it('reads back a slot\'s recorded ranges layout with its ranges', () => {
    const recorded = { platformTierProfileId: PROFILE_ID, type: TierProfileType.RANGES, ranges: SEED_RANGES.ranges };

    expect(SlotTierLayoutSchema.parse(recorded)).toEqual(recorded);
  });
});

describe('slotTierLayoutOf', () => {
  const stamps = { code: 'TIERS_6_OF_10', name: '6 tiers of 10', description: 'Six tiers of ten.', sources: ODDS_FIRST, createdAt: new Date(0), updatedAt: new Date(0) };
  const SHOWN_SIX_OF_TEN = { type: SIX_OF_TEN.type, tierSize: SIX_OF_TEN.tierSize, lastTier: SIX_OF_TEN.lastTier };

  it('lays a slot out by its profile, or by the slot\'s own size and last tier in place of both of the profile\'s, and never shows the profile\'s number of tiers as the slot\'s', () => {
    const profile: PlatformTierProfile = { id: PROFILE_ID, ...stamps, ...SIX_OF_TEN };

    expect(slotTierLayoutOf(profile, CAPPED_EIGHTS, TierSpread.FIXED_SIZE)).toEqual({ platformTierProfileId: PROFILE_ID, type: TierProfileType.EQUAL_GROUPS, ...CAPPED_EIGHTS, spread: TierSpread.FIXED_SIZE });
    expect(slotTierLayoutOf(profile, null, TierSpread.FIXED_SIZE)).toEqual({ platformTierProfileId: PROFILE_ID, ...SHOWN_SIX_OF_TEN, spread: TierSpread.FIXED_SIZE });
  });

  it('records an evenly spread field as spread evenly, with no tier size, since no tier took the profile\'s size', () => {
    const profile: PlatformTierProfile = { id: PROFILE_ID, ...stamps, ...SIX_OF_TEN };

    expect(slotTierLayoutOf(profile, null, TierSpread.EVEN)).toEqual({ platformTierProfileId: PROFILE_ID, ...SHOWN_SIX_OF_TEN, tierSize: null, spread: TierSpread.EVEN });
  });

  it('lays a slot out by a ranges profile\'s own ranges, which take no tier size', () => {
    const profile: PlatformTierProfile = { id: PROFILE_ID, ...stamps, name: 'Seeds', type: TierProfileType.RANGES, ranges: SEED_RANGES.ranges };

    for (const own of [null, CAPPED_EIGHTS]) {
      expect(slotTierLayoutOf(profile, own, null)).toEqual({ platformTierProfileId: PROFILE_ID, type: TierProfileType.RANGES, ranges: SEED_RANGES.ranges });
    }
  });
});

describe('placeByLayout — the one choice between a ranges and an equal-groups layout', () => {
  it('places a ranges layout by each place\'s first-source value, with no tier size of its own', () => {
    expect(placeByLayout(SEED_RANGES, 3, [1, 1, 2, 5])).toEqual({ tierIndexes: [0, 0, 1, 2], spread: null, tierSize: null });
  });

  it('places an equal-groups layout by order alone, whatever the values', () => {
    const values = Array.from({ length: 40 }, (_, index) => 40 - index);

    expect(placeByLayout(SIX_OF_TEN, 6, values)).toEqual(placeByLayout(SIX_OF_TEN, 6, unvalued(40)));
  });

  it('lays 32 players out as a Clutch Card\'s stars: five in each of tiers 1 to 5 and the seven left in tier 6', () => {
    const stars: EqualGroupsLayout = { type: TierProfileType.EQUAL_GROUPS, tierCount: 6, tierSize: 5, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };

    expect(sizes(placeByLayout(stars, 6, unvalued(32)).tierIndexes, 6)).toEqual({ inTier: [5, 5, 5, 5, 5, 7], inNone: 0 });
  });
});

describe('slotLayoutOf — the one layout in force for an event slot', () => {
  it('answers the slot\'s own groups whole, never the profile\'s cap beside the slot\'s size, and the profile\'s whole when the slot has none', () => {
    const own: SlotOwnGroups = { tierSize: 4, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };

    expect(slotLayoutOf(SIX_OF_TEN_CAPPED, own)).toEqual({ type: TierProfileType.EQUAL_GROUPS, ...own });
    expect(slotLayoutOf(SIX_OF_TEN_CAPPED, null)).toEqual(SIX_OF_TEN_CAPPED);
  });
});

describe('ownGroupsOf — what a slot keeps of the three values it is given', () => {
  const given = { tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 15 } as const;

  it('keeps nothing when all three are its league\'s profile\'s, so the slot goes on following its league', () => {
    expect(ownGroupsOf(SIX_OF_TEN_CAPPED, given)).toBeNull();
  });

  it.each([
    ['how many tiers there are', { ...given, tierCount: 5 }],
    ['the tier size', { ...given, tierSize: 9 }],
    ['the last tier\'s cap', { ...given, lastTierMax: 14 }],
    ['what the last tier takes', { tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.ALL_REMAINING } as const],
  ])('keeps the size and the last tier\'s rule when only %s differs from the profile', (_what, tiers) => {
    const own = ownGroupsOf(SIX_OF_TEN_CAPPED, tiers);

    expect(own && { tierCount: tiers.tierCount, ...own }).toEqual(tiers);
    expect(own).not.toHaveProperty('tierCount');
  });
});

describe('tiersOfCount — a slot\'s tiers once there are more or fewer', () => {
  const keyed = (...tierKeys: string[]) => tierKeys.map((tierKey) => ({ tierKey }));

  it('keeps the first tiers by their keys and drops from the end, numbering from 1', () => {
    expect(tiersOfCount(keyed('tier-1', 'tier-3', 'tier-2'), 2)).toEqual([{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-3', tierNumber: 2 }]);
  });

  it('adds new tiers at the end under keys no tier has, and makes them all for a slot with none', () => {
    expect(tiersOfCount(keyed('tier-1', 'tier-3'), 4).map(({ tierKey }) => tierKey)).toEqual(['tier-1', 'tier-3', 'tier-4', 'tier-5']);
    expect(tiersOfCount([], 2)).toEqual([{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-2', tierNumber: 2 }]);
  });
});
