import {
  type ContestScoring,
  type ContestScoringRequest,
  type SportNoun,
  formatContestRules,
  formatEntriesPerTeamSentence,
} from '@poolmaster/shared/domain';
import type { ContestRulesDraft } from './contest-rules-form';
import { scoringSettingsUiFor } from './contest-scoring-settings';

/**
 * The rules sentence a contest's row reads to members, as Create and Edit contest preview it: its
 * rules, how its picks score when the rules sentence does not say, and its entries per team.
 * `scoring` is the settings the form sends (null: none, so the contest takes its setup's);
 * `draft` is the scoring the contest will have, which a pick'em's sentence words: what a pick names
 * where it is against the spread (#2018) and what a correct pick scores (#2452).
 */
export function membersWillSeeRules(
  configuration: ContestRulesDraft,
  { scoring, draft }: { scoring: ContestScoringRequest | null; draft: ContestScoring },
  { participant, salaryCap, tierCount }: {
    participant: SportNoun;
    salaryCap: number | null;
    tierCount: number;
  },
) {
  return [
    formatContestRules(configuration, draft, tierCount, participant, salaryCap),
    scoring ? scoringSettingsUiFor(scoring).describe(scoring, configuration.contestType) : null,
    `${formatEntriesPerTeamSentence(configuration.maxEntriesPerSquad)}.`,
  ].filter((sentence) => sentence !== null).join(' ');
}
