import type { ContestScoringDto, ContestScoringRequest } from '@/lib/api';
import { type ContestGamesWords, type ContestTierCounts, type SportNoun, formatContestRules, formatEntriesPerTeamSentence } from '@poolmaster/contract';
import type { ContestRulesDraft } from './contest-rules/rules-module';
import { scoringSettingsUiFor } from './contest-scoring-settings';
import { contestRulesOf } from './contest-type-table';

/**
 * The rules sentence a contest's row reads to members, as Create and Edit contest preview it: its
 * rules as its contest type's rules module words them (a pick'em's with the scoring it will
 * have, #3379), how its picks score when the rules sentence does not say, and its entries per team.
 * `scoring` is the settings the form sends (null: none, so the contest takes its setup's);
 * `draft` is the scoring the contest will have, which a pick'em's sentence words: what a pick names
 * where it is against the spread (#2018) and what a correct pick scores (#2452).
 */
export function membersWillSeeRules(
  configuration: ContestRulesDraft,
  { scoring, draft }: { scoring: ContestScoringRequest | null; draft: ContestScoringDto },
  { participant, salaryCap, tiers, games, byeCountsAsWin }: {
    participant: SportNoun;
    salaryCap: number | null;
    tiers: ContestTierCounts;
    /** What the contest's games are like, as the API says of the contest or its offering (#4623). */
    games: ContestGamesWords;
    /** Whether a bye counts as a win, as the API says of the contest or its setup (#2170). */
    byeCountsAsWin: boolean;
  },
) {
  return [
    formatContestRules(contestRulesOf(configuration.contestType).words(configuration, draft), tiers, participant, salaryCap, games),
    scoring ? scoringSettingsUiFor(scoring).describe(scoring, byeCountsAsWin) : null,
    `${formatEntriesPerTeamSentence(configuration.maxEntriesPerSquad)}.`,
  ].filter((sentence) => sentence !== null).join(' ');
}
