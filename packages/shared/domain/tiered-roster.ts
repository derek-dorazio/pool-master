/**
 * A tiered contest's roster arithmetic (#479). The event owns the tiers; the contest owns how
 * many picks each tier takes. Every tier takes the same number, so the roster is never stored:
 * it is the event's tier count times the contest's picks per tier, whatever the tiers are now.
 * An entry picks from every tier of the event.
 */

import type { ContestTierCounts } from '@poolmaster/contract';

/** How many golfers a full tiered entry holds. */
export function getTieredRosterSize(tierCount: number, picksPerTier: number): number {
  return tierCount * picksPerTier;
}

/**
 * The "picks that count" a new tiered contest starts with: all but two tiers' worth, so 4 of 6
 * with one pick per tier and 8 of 12 with two. Never below one, and never above the roster,
 * which is what an event with two tiers or fewer would otherwise give.
 */
function getDefaultCountedScores(tierCount: number, picksPerTier: number): number {
  const rosterSize = getTieredRosterSize(tierCount, picksPerTier);
  return Math.min(rosterSize, Math.max(1, (tierCount - 2) * picksPerTier));
}

/** One picks-per-tier value a tiered contest may take, with what it makes (#2107). */
export type TieredRosterChoice = {
  picksPerTier: number;
  /** The entry's roster: the tier count times the picks per tier. */
  rosterSize: number;
  /** The scores that count a contest starts with at this picks per tier. */
  countedScoresDefault: number;
};

/**
 * The picks per tier a tiered contest may take on tiers of these sizes (#2107): 1 up to the
 * smallest tier's size, since a tier cannot give an entry more of it than it holds. None while
 * the event has no tiers, or a tier is still empty.
 */
export function tieredRosterChoices(tierSizes: readonly number[]): TieredRosterChoice[] {
  const picksPerTierMax = tierSizes.length === 0 ? 0 : Math.min(...tierSizes);
  return Array.from({ length: picksPerTierMax }, (_, index) => ({
    picksPerTier: index + 1,
    rosterSize: getTieredRosterSize(tierSizes.length, index + 1),
    countedScoresDefault: getDefaultCountedScores(tierSizes.length, index + 1),
  }));
}

/** Why a contest's tiered rules do not fit its tiers: more picks per tier than any choice, or more counted scores than its choice's roster. */
export type TieredRulesProblem =
  | { problem: 'PICKS_PER_TIER_TOO_HIGH'; picksPerTierMax: number }
  | { problem: 'COUNTED_SCORES_TOO_HIGH'; rosterSize: number };

/**
 * What is wrong with tiered rules on the tiers these choices (`tieredRosterChoices`) are for, or
 * null (#4337): the one judgement of them, made from the rows the rules form is given, so a save
 * and the form never disagree. With no choices, while a tier is empty, there is nothing to judge
 * by yet: null. Opening a contest refuses that state itself.
 */
export function tieredRulesProblem(
  rules: { picksPerTier: number; countedScores: number },
  choices: readonly TieredRosterChoice[],
): TieredRulesProblem | null {
  if (choices.length === 0) return null;
  const choice = choices.find((each) => each.picksPerTier === rules.picksPerTier);
  if (choice === undefined) {
    return { problem: 'PICKS_PER_TIER_TOO_HIGH', picksPerTierMax: Math.max(...choices.map((each) => each.picksPerTier)) };
  }
  return rules.countedScores > choice.rosterSize ? { problem: 'COUNTED_SCORES_TOO_HIGH', rosterSize: choice.rosterSize } : null;
}

/**
 * A tiered or Clutch Card contest's tier counts (#3162): its set's `tierCount` tiers and the roster
 * they make at `picksPerTier`; no roster while the set has no tiers. The one place the API works
 * them out for a contest's rules sentence, so no reader multiplies them itself.
 */
export function contestTierCounts(tierCount: number, picksPerTier: number | null): ContestTierCounts {
  return { tierCount, rosterSize: picksPerTier === null || tierCount === 0 ? null : getTieredRosterSize(tierCount, picksPerTier) };
}
