import type { ContestType, SportNoun } from '@poolmaster/contract';
import { EMPTY_CONTEST_RULES, type ContestRulesBounds, type ContestRulesDraft, type ContestRulesValues, type RulesResult } from './contest-rules/rules-module';
import { contestRulesOf } from './contest-type-table';

/**
 * The rules form's two readings, for Create and Edit contest: the form's values into the rules the
 * request sends, and saved rules into the form's values. Each asks the contest type's rules
 * module (`contest-type-table.ts`) and names no contest type itself.
 */

/**
 * The configuration the rules fields describe for a contest type, or the first thing wrong with
 * them in the words the form shows.
 */
export function parseContestRules(
  formValues: ContestRulesValues,
  contestType: ContestType,
  bounds: ContestRulesBounds,
  participant: SportNoun,
): RulesResult {
  // A contest type that fixes its entry limit (#2629) sends the API's fixed limit, whatever the hidden fields hold.
  const values = bounds.fixedEntryLimit === null
    ? formValues
    : { ...formValues, unlimitedEntries: false, maxEntriesPerTeam: String(bounds.fixedEntryLimit) };
  return contestRulesOf(contestType).parse(values, { bounds, participant });
}

/**
 * The form's values for a saved configuration or a preset. Only its own format's fields change;
 * the other formats' keep what `current` holds.
 */
export function toContestRulesValues(
  configuration: ContestRulesDraft,
  current: ContestRulesValues = EMPTY_CONTEST_RULES,
): ContestRulesValues {
  return {
    // Only the rules fields: `current` may be a whole form's values.
    countedScores: current.countedScores,
    maxEntriesPerTeam: configuration.maxEntriesPerSquad == null ? current.maxEntriesPerTeam : String(configuration.maxEntriesPerSquad),
    pickEmMode: current.pickEmMode,
    pickEmRanked: current.pickEmRanked,
    pickEmRankedTopN: current.pickEmRankedTopN,
    picksPerEntry: current.picksPerEntry,
    picksPerTier: current.picksPerTier,
    rosterSize: current.rosterSize,
    maxSquaresPerEntry: current.maxSquaresPerEntry,
    survivorLives: current.survivorLives,
    survivorReuseTeams: current.survivorReuseTeams,
    unlimitedEntries: configuration.maxEntriesPerSquad == null,
    ...contestRulesOf(configuration.contestType).toValues(configuration),
  };
}
