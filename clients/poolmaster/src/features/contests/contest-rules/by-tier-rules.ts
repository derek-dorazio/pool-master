import { displayString } from '@poolmaster/contract/display-strings';
import type { SportNoun } from '@poolmaster/contract';
import type { TieredRosterChoiceDto } from '@/lib/api';
import {
  countOf,
  outOfRange,
  parseWholeNumber,
  upTo,
  withEntryLimit,
  type ContestRulesValues,
  type NumberRange,
} from './rules-module';

/**
 * What the two variants that pick by tier share: a tiered contest picks from its event's field
 * and a Clutch Card from its player set (#2030), and both state picks per tier and scores that
 * count. Each variant's own file gives its tag, its schema's ranges and its word for what is
 * picked; nothing here names a contest type.
 */

/** The two by-tier fields' ranges, as the variant's rules request schema states them. */
export type ByTierRanges = { picksPerTier: NumberRange; countedScores: NumberRange };

/** The event's picks-per-tier choice a typed value names: the choices are the API's, so they are the range. */
function choiceFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  const parsed = Number(picksPerTier);
  return choices.find((candidate) => candidate.picksPerTier === parsed);
}

/**
 * "Scores that count" follows picks per tier: a new picks-per-tier value resets it to the API's
 * default for the event's tiers. Returns null when there is nothing to reset to.
 */
export function defaultCountedScoresFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  const choice = choiceFor(picksPerTier, choices);
  return choice === undefined ? null : String(choice.countedScoresDefault);
}

/** The roster a picks-per-tier value makes on the event's tiers, or null when it offers none. */
export function tieredRosterSizeFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  return choiceFor(picksPerTier, choices)?.rosterSize ?? null;
}

/**
 * The by-tier rules, against the event's picks-per-tier choices. An event whose tiers are not all
 * filled offers none, so there is no roster to check "Scores that count" against; the API checks
 * the tiers it has.
 */
export function parseByTierRules<Tag extends string>(
  contestType: Tag,
  ranges: ByTierRanges,
  values: ContestRulesValues,
  choices: readonly TieredRosterChoiceDto[],
  participant: SportNoun,
) {
  // The event's choices are the picks per tier its tiers take, in order; the last is the most.
  const picksPerTierRange = upTo(ranges.picksPerTier, choices.at(-1)?.picksPerTier);
  const picksPerTier = parseWholeNumber(values.picksPerTier, picksPerTierRange);
  const choice = choices.find((candidate) => candidate.picksPerTier === picksPerTier);
  if (picksPerTier === null || (choices.length > 0 && choice === undefined)) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesPicksPerTier'), picksPerTierRange) };
  }
  const countedScores = parseWholeNumber(values.countedScores, upTo(ranges.countedScores, choice?.rosterSize));
  if (countedScores === null) {
    return {
      configuration: null,
      error: choice === undefined
        ? outOfRange(displayString('page.contests.rulesScoresThatCount'), ranges.countedScores)
        : displayString('page.contests.rulesCountPicked', { picks: countOf(choice.rosterSize, participant) }),
    };
  }
  return withEntryLimit(values, { contestType, picksPerTier, countedScores });
}

/** The form's values for the two by-tier fields, from saved rules. */
export function byTierValues(configuration: { picksPerTier: number; countedScores: number }): Partial<ContestRulesValues> {
  return { countedScores: String(configuration.countedScores), picksPerTier: String(configuration.picksPerTier) };
}
