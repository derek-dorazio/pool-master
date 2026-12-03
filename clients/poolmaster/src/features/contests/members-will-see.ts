import {
  type ContestScoring,
  type ContestScoringSettings,
  type SportNoun,
  formatContestRules,
  formatEntriesPerTeamSentence,
} from '@poolmaster/shared/domain';
import type { ContestConfigurationRequest } from '@poolmaster/shared/dto';
import { SCORING_SETTINGS_UI } from './contest-scoring-settings';

/**
 * The rules sentence a contest's row reads to members, as Create and Edit contest preview it: its
 * rules, how its picks score when the rules sentence does not say, and its entries per team.
 * Edit contest does not change the scoring settings, so it passes none and the sentence leaves
 * them out. `setupScoring` is the template's or the contest's scoring, the API's: a pick'em's
 * sentence names the team that covers where it is against the spread (#2018).
 */
export function membersWillSeeRules(
  configuration: ContestConfigurationRequest,
  scoring: ContestScoringSettings | null,
  { participant, salaryCap, setupScoring, tierCount }: {
    participant: SportNoun;
    salaryCap: number | null;
    setupScoring: ContestScoring | null;
    tierCount: number;
  },
) {
  return [
    formatContestRules(configuration, tierCount, participant, salaryCap, setupScoring),
    scoring ? SCORING_SETTINGS_UI[scoring.scoringDefinition].describe(scoring, configuration.contestType) : null,
    `${formatEntriesPerTeamSentence(configuration.maxEntriesPerSquad)}.`,
  ].filter((sentence) => sentence !== null).join(' ');
}
