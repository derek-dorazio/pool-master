import type { ContestScoringDto, ContestScoringRequest } from '@/lib/api';
import { type ContestRulesWords, type ContestTierCounts, type SportNoun, ContestType, formatContestRules, formatEntriesPerTeamSentence } from '@poolmaster/contract';
import type { ContestRulesDraft } from './contest-rules-form';
import { isPickEmScoring, scoringSettingsUiFor } from './contest-scoring-settings';

/**
 * The form's rules as the rules sentence words them, a pick'em's with the scoring it will have
 * (#3379). Both come from one setup, whose answer pairs its contest type with its scoring, so a
 * pick'em's draft always carries settings: one that does not is a defect, refused rather than
 * worded as a shorter preview.
 */
function rulesWords(configuration: ContestRulesDraft, draft: ContestScoringDto): ContestRulesWords {
  if (configuration.contestType !== ContestType.PICK_EM) return configuration;
  if (!isPickEmScoring(draft)) {
    throw new Error(`A pick'em's rules came with ${draft.scoringDefinition} scoring and no pick'em settings`);
  }
  return { ...configuration, scoring: draft };
}

/**
 * The rules sentence a contest's row reads to members, as Create and Edit contest preview it: its
 * rules, how its picks score when the rules sentence does not say, and its entries per team.
 * `scoring` is the settings the form sends (null: none, so the contest takes its setup's);
 * `draft` is the scoring the contest will have, which a pick'em's sentence words: what a pick names
 * where it is against the spread (#2018) and what a correct pick scores (#2452).
 */
export function membersWillSeeRules(
  configuration: ContestRulesDraft,
  { scoring, draft }: { scoring: ContestScoringRequest | null; draft: ContestScoringDto },
  { participant, salaryCap, tiers, byeCountsAsWin }: {
    participant: SportNoun;
    salaryCap: number | null;
    tiers: ContestTierCounts;
    /** Whether a bye counts as a win, as the API says of the contest or its setup (#2170). */
    byeCountsAsWin: boolean;
  },
) {
  return [
    formatContestRules(rulesWords(configuration, draft), tiers, participant, salaryCap),
    scoring ? scoringSettingsUiFor(scoring).describe(scoring, byeCountsAsWin) : null,
    `${formatEntriesPerTeamSentence(configuration.maxEntriesPerSquad)}.`,
  ].filter((sentence) => sentence !== null).join(' ');
}
