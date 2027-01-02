import { z } from 'zod';
import { FieldOrderBasis, PlatformTierProfileLastTier, TierProfileType, TierSpread } from '@poolmaster/contract';
import type { DomainEntity } from './types';

/**
 * Tier profiles (#1844): how an event's field is laid out in pick tiers. A profile is defined
 * once for the platform and each sport league names one; nothing is set per sport. A new event
 * of the league starts with the profile's tier count. The field is put in order by the profile's
 * own source list (#2160), and then laid out by the profile's type:
 *
 * - EQUAL_GROUPS fills each tier but the last with `tierSize` participants, in that order. The
 *   last tier takes everyone left (ALL_REMAINING), or at most `lastTierMax` (CAPPED), when whoever
 *   is beyond the cap is in no tier and can't be picked. A field too small to reach the last tier
 *   is split evenly over the tiers instead, larger tiers first: a rule fixed here, not a profile
 *   setting.
 * - RANGES puts each participant in the tier whose range holds their value of the profile's first
 *   source (seed 1; seeds 2 to 4; seed 5 and up), so two 1 seeds are both in tier 1. The values are
 *   the source's own, so a RANGES profile orders by SEED or RANKING first, never ODDS or RATING.
 */

export const PLATFORM_TIER_PROFILE_TIER_COUNT_MAX = 20;
export const PLATFORM_TIER_PROFILE_TIER_SIZE_MAX = 500;
/** The largest seed or rank a range can name. */
const PLATFORM_TIER_PROFILE_RANGE_VALUE_MAX = 1000;

/**
 * The values a profile orders a field by, first deciding (#2160): each basis at most once, at
 * least one.
 */
export const ProfileSourcesSchema = z.array(z.enum(FieldOrderBasis)).min(1).max(Object.keys(FieldOrderBasis).length)
  .refine((sources) => new Set(sources).size === sources.length, 'List each source once.')
  .describe('The values the field is put in order by, first deciding: the first every participant has orders the field, and the later ones break ties. Each of ODDS, SEED, RANKING and RATING at most once.');

/** One tier of a RANGES layout: the seeds or ranks it takes. */
export const TierRangeSchema = z.object({
  tierNumber: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_TIER_COUNT_MAX).describe('The tier, from 1.'),
  fromValue: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_RANGE_VALUE_MAX).describe('The lowest seed or rank the tier takes.'),
  toValue: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_RANGE_VALUE_MAX).nullable()
    .describe('The highest seed or rank the tier takes. Null: everyone from fromValue on, which only the last tier may be.'),
}).describe('The seeds or ranks one tier takes.');
export type TierRange = z.infer<typeof TierRangeSchema>;

const EqualGroupsShape = {
  type: z.literal(TierProfileType.EQUAL_GROUPS),
  tierCount: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_TIER_COUNT_MAX)
    .describe('How many tiers a new event starts with.'),
  tierSize: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_TIER_SIZE_MAX)
    .describe('How many participants auto-tiering puts in each tier before the last.'),
};
/** Equal groups come in two shapes, one for each last tier, so a cap is there exactly when the last tier is capped. */
export const AllRemainingGroupsLayoutSchema = z.object({
  ...EqualGroupsShape,
  lastTier: z.literal(PlatformTierProfileLastTier.ALL_REMAINING).describe('The last tier takes everyone left, so it has no cap.'),
}).describe('Tiers of equal size, filled in the field\'s order, the last taking everyone left.');
export const CappedGroupsLayoutSchema = z.object({
  ...EqualGroupsShape,
  lastTier: z.literal(PlatformTierProfileLastTier.CAPPED).describe('The last tier takes at most lastTierMax, with anyone beyond in no tier and not pickable.'),
  lastTierMax: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_TIER_SIZE_MAX).describe('The most the last tier takes.'),
}).describe('Tiers of equal size, filled in the field\'s order, the last taking no more than its cap.');

export const RangesLayoutSchema = z.object({
  type: z.literal(TierProfileType.RANGES),
  ranges: z.array(TierRangeSchema).min(1).max(PLATFORM_TIER_PROFILE_TIER_COUNT_MAX)
    .describe('Each tier\'s seeds or ranks, by tier number from 1: one per tier, with no gap or overlap, and only the last open-ended.'),
}).describe('Tiers by ranges of the first source\'s values.');

/**
 * How a field is laid out in pick tiers (#2160): EQUAL_GROUPS, tiers of one size in the field's
 * order; or RANGES, each tier the seeds or ranks its range holds.
 */
export type TierLayout = z.infer<typeof AllRemainingGroupsLayoutSchema> | z.infer<typeof CappedGroupsLayoutSchema> | z.infer<typeof RangesLayoutSchema>;
export type EqualGroupsLayout = Extract<TierLayout, { type: 'EQUAL_GROUPS' }>;

/** How many tiers a new event starts with: the profile's count, or one per range. */
export function tierCountOf(layout: TierLayout): number {
  return layout.type === TierProfileType.EQUAL_GROUPS ? layout.tierCount : layout.ranges.length;
}

/** What an equal-groups layout says of its last tier, by itself: a cap only where there is one. */
export function lastTierOf(layout: EqualGroupsLayout) {
  return layout.lastTier === PlatformTierProfileLastTier.CAPPED
    ? { lastTier: layout.lastTier, lastTierMax: layout.lastTierMax }
    : { lastTier: layout.lastTier };
}

/** The profile a slot's layout came from (#2205, #2044), by id; screens name it by its code's words. */
const ProfileOfLayoutSchema = {
  platformTierProfileId: z.uuid().describe('The tier profile the layout came from: the sport league\'s when the set was tiered.'),
};

/** What a slot says of its equal groups beside the layout: the size used, and how the field was filled. */
const SlotGroupsShape = {
  ...ProfileOfLayoutSchema,
  tierSize: z.number().int().min(1).max(PLATFORM_TIER_PROFILE_TIER_SIZE_MAX).nullable()
    .describe('How many participants each tier before the last took: the profile\'s size, or the one an admin sent. Null when the field was spread evenly, so no one size applies.'),
  spread: z.enum(TierSpread).nullable()
    .describe('How the field was filled (#1867): FIXED_SIZE, each tier but the last at tierSize; EVEN, spread evenly, larger tiers first, because the event\'s tier count is not the profile\'s or its field is too small for that size. Null for a set last auto-tiered before this was recorded.'),
};

/**
 * The tier layout an event's field was last auto-tiered with: its sport league's profile at the
 * time, with the tier size an admin sent instead, if any, and how the field was actually filled
 * (#1867). Stored on the event with the tiers.
 */
export const SlotTierLayoutSchema = z.discriminatedUnion('type', [
  z.discriminatedUnion('lastTier', [CappedGroupsLayoutSchema.extend(SlotGroupsShape), AllRemainingGroupsLayoutSchema.extend(SlotGroupsShape)]),
  RangesLayoutSchema.extend(ProfileOfLayoutSchema),
]).describe('The tier layout an event slot\'s set was last auto-tiered with: its tier profile\'s, with any tier size an admin sent instead, and how the field was filled.');
export type SlotTierLayout = z.infer<typeof SlotTierLayoutSchema>;

/**
 * What an event slot keeps of the layout it was tiered with (#2044): the profile, any tier size an
 * admin sent instead (EQUAL_GROUPS only), and how the field was filled (#1867).
 */
export interface SlotTierSettings {
  platformTierProfileId: string;
  tierSize: number | null;
  /** EQUAL_GROUPS only; null for a RANGES layout, where each tier holds its range and no spread applies. */
  spread: TierSpread | null;
}

/**
 * The layout a slot was tiered with: its profile's own, with the slot's tier size where one was
 * sent, and the spread the placement recorded. An evenly spread field has no tier size.
 */
export function slotTierLayoutOf(profile: TierProfileLayout, tierSize: number | null, spread: TierSpread | null): SlotTierLayout {
  const of = { platformTierProfileId: profile.id };
  return profile.type === TierProfileType.RANGES
    ? { type: TierProfileType.RANGES, ...of, ranges: profile.ranges.map(({ tierNumber, fromValue, toValue }) => ({ tierNumber, fromValue, toValue })) }
    : {
      type: TierProfileType.EQUAL_GROUPS,
      ...of,
      tierCount: profile.tierCount,
      tierSize: spread === TierSpread.EVEN ? null : tierSize ?? profile.tierSize,
      spread,
      ...lastTierOf(profile),
    };
}

/** A tier profile's layout alone, by its id: what a slot tiered with it is shown by. */
export type TierProfileLayout = TierLayout & { id: string };

/** A named tier layout, defined once for the platform; each sport league names one (`SportLeague.platformTierProfileId`). */
export type PlatformTierProfile = DomainEntity & TierLayout & {
  /** The profile's key: what migrations, seed scripts and test data find it by, never its name. */
  code: string;
  name: string;
  /** Plain English for agents and root admins: what the profile is and why it exists (#2194). Not shown to commissioners or members, who read the display strings keyed by `code`. */
  description: string;
  /** The values the field is ordered by, first deciding (#2160). */
  sources: FieldOrderBasis[];
};

/** A tier profile's layout and sources, as a write sends them. */
export type TierProfileValues = TierLayout & { sources: readonly FieldOrderBasis[] };

/** Why a tier profile's values can't be used: which of them it is about, and what is wrong, for the log. */
export interface TierLayoutProblem {
  field: 'ranges' | 'sources';
  problem: string;
}

/**
 * Why a tier profile's layout and sources can't lay out a field, or null when they can: a source
 * listed twice (the request's JSON schema can't say so, so it is said here); ranges
 * out of tier order, with a gap or an overlap, or open before the last; ranges ordered by odds,
 * which have no seed-like values. Equal groups with each source once always can: their cap is part of the layout's shape.
 */
export function findTierLayoutProblem(values: TierProfileValues): TierLayoutProblem | null {
  if (new Set(values.sources).size !== values.sources.length) return { field: 'sources', problem: 'List each source once.' };
  if (values.type === TierProfileType.EQUAL_GROUPS) return null;
  if (values.sources[0] !== FieldOrderBasis.SEED && values.sources[0] !== FieldOrderBasis.RANKING) {
    return { field: 'sources', problem: 'Ranges are seeds or ranks, so a ranges profile orders by seed or rank first.' };
  }
  const problem = findRangesProblem(values.ranges);
  return problem === null ? null : { field: 'ranges', problem };
}

/** Why a RANGES layout's ranges don't follow on from each other, or null when they do. */
function findRangesProblem(ranges: readonly TierRange[]): string | null {
  for (const [index, range] of ranges.entries()) {
    if (range.tierNumber !== index + 1) return 'List the ranges by tier, from tier 1, one each.';
    if (range.toValue !== null && range.toValue < range.fromValue) return `Tier ${range.tierNumber}'s range ends before it starts.`;
    if (range.toValue === null && index !== ranges.length - 1) return 'Only the last tier can take everyone from its first value on.';
    const previous = ranges[index - 1];
    if (previous === undefined) continue;
    if (previous.toValue !== null && range.fromValue !== previous.toValue + 1) {
      return `Tier ${range.tierNumber} must start right after tier ${previous.tierNumber} ends, with no gap or overlap.`;
    }
  }
  return null;
}

/**
 * Each value's tier index in a RANGES layout (#2160): the tier whose range holds it, by the value
 * and never by position, so two 1 seeds are both in tier 1. A value in no range, or none at all,
 * is in no tier. `tierCount` is how many tiers the event has: a range beyond them goes in its last.
 */
function placeInRanges(
  ranges: readonly TierRange[],
  tierCount: number,
  values: ReadonlyArray<number | null | undefined>,
): Array<number | null> {
  return values.map((value) => {
    if (value == null) return null;
    const index = ranges.findIndex((range) => value >= range.fromValue && (range.toValue === null || value <= range.toValue));
    return index === -1 ? null : Math.min(index, tierCount - 1);
  });
}

/**
 * Each place in an ordered field's tier, by index into the event's tiers, or null for a place
 * beyond a capped last tier. `tierCount` is how many tiers the event has, which an admin may
 * have changed from the layout's.
 *
 * With `requestedTierSize` (the admin's correction), each tier but the last takes that many.
 * Otherwise an event that still has the layout's tier count gets the layout's size while the
 * field reaches the last tier. Either way the last tier takes the rest, or up to its cap. Any
 * other tier count, or a field too small for the layout, is spread evenly, larger tiers first
 * (22 on four tiers is 6/6/5/5), with no cap, so no tier is left empty unless the field is
 * smaller than the tier count.
 */
function placeInTiers(
  layout: EqualGroupsLayout,
  tierCount: number,
  fieldSize: number,
  requestedTierSize?: number,
): { tierIndexes: Array<number | null>; spread: TierSpread; tierSize: number | null } {
  const fitsLayout = tierCount === layout.tierCount && fieldSize > (tierCount - 1) * layout.tierSize;
  const tierSize = requestedTierSize ?? (fitsLayout ? layout.tierSize : undefined);
  if (tierSize === undefined) {
    const tierIndexAt = evenSpreadTierIndex(fieldSize, tierCount);
    return { tierIndexes: Array.from({ length: fieldSize }, (_, index) => tierIndexAt(index)), spread: TierSpread.EVEN, tierSize: null };
  }
  const beforeLastTier = (tierCount - 1) * tierSize;
  const placesInTiers = layout.lastTier === PlatformTierProfileLastTier.CAPPED
    ? beforeLastTier + layout.lastTierMax
    : Number.POSITIVE_INFINITY;
  return {
    tierIndexes: Array.from({ length: fieldSize }, (_, index) => (index < placesInTiers
      ? Math.min(Math.floor(index / tierSize), tierCount - 1)
      : null)),
    spread: TierSpread.FIXED_SIZE,
    tierSize,
  };
}

/**
 * Each place in an ordered field's tier by a profile's layout (#2160): RANGES by each place's value
 * of the profile's first source (`placeInRanges`), EQUAL_GROUPS in order (`placeInTiers`). The one
 * choice between the two, for team and player sets alike (#2030).
 */
export function placeByLayout(
  layout: TierLayout,
  tierCount: number,
  firstSourceValues: ReadonlyArray<number | null | undefined>,
  requestedTierSize?: number,
): { tierIndexes: Array<number | null>; spread: TierSpread | null; tierSize: number | null } {
  if (layout.type === TierProfileType.RANGES) {
    return { tierIndexes: placeInRanges(layout.ranges, tierCount, firstSourceValues), spread: null, tierSize: null };
  }
  return placeInTiers(layout, tierCount, firstSourceValues.length, requestedTierSize);
}

/**
 * The tier index of the participant at `index` when `fieldSize` participants are spread evenly
 * over `tierCount` tiers in order, the first `fieldSize % tierCount` tiers taking one more.
 */
function evenSpreadTierIndex(fieldSize: number, tierCount: number): (index: number) => number {
  const smallSize = Math.floor(fieldSize / tierCount);
  const largeTierCount = fieldSize % tierCount;
  const inLargeTiers = largeTierCount * (smallSize + 1);
  return (index) => (index < inLargeTiers
    ? Math.floor(index / (smallSize + 1))
    : largeTierCount + Math.floor((index - inLargeTiers) / smallSize));
}
