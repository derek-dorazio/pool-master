import {
  type ContestScoring,
  type ContestScoringRequest,
  type SportNoun,
  formatContestRules,
  formatEntriesPerTeamSentence,
} from '@poolmaster/shared/domain';
import type { ContestConfigurationRequest } from '@poolmaster/shared/dto';
import { scoringSettingsUiFor } from './contest-scoring-settings';

/**
 * The rules sentence a contest's row reads to members, as Create and Edit contest preview it: its
 * rules, how its picks score when the rules sentence does not say, and its entries per team.
 * `scoring` is the settings the form holds, or null when it sends none; `setupScoring` is the
 * template's or the contest's scoring, the API's, which the sentence reads when the form sends
 * none: a pick'em's sentence names the team that covers where it is against the spread (#2018),
 * and what a correct pick scores (#2452).
 */
export function membersWillSeeRules(
  configuration: ContestConfigurationRequest,
  scoring: ContestScoringRequest | null,
  { participant, salaryCap, setupScoring, tierCount }: {
    participant: SportNoun;
    salaryCap: number | null;
    setupScoring: ContestScoring | null;
    tierCount: number;
  },
) {
  return [
    formatContestRules(configuration, tierCount, participant, salaryCap, scoring ?? setupScoring),
    scoring ? scoringSettingsUiFor(scoring).describe(scoring, configuration.contestType) : null,
    `${formatEntriesPerTeamSentence(configuration.maxEntriesPerSquad)}.`,
  ].filter((sentence) => sentence !== null).join(' ');
}
