import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus } from '@poolmaster/contract';
import type { ContestSummaryDto, FinishedContestDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { actionOf, type ActionData } from '@/features/shared/ui';
import { deleteContestWrite, openContestWrite } from './contest-lifecycle-writes';

/**
 * The "⋯" on a contest's row in Commissioner tools › Contests: a contest still in setup opens to
 * the league or is deleted from here, each after the question its write asks; one members can see
 * opens the page they see. Whether the league takes the change is the API's (an inactive league
 * refuses it, #2692), and the question shows its answer.
 */
export function contestRowActions(contest: ContestSummaryDto, { leagueCode, leagueId }: { leagueCode: string; leagueId: string }): ActionData[] {
  const testPrefix = `manage-contests-actions-${contest.id}`;
  if (contest.status !== ContestStatus.DRAFT) return [viewAsMembers(leagueCode, contest.id, testPrefix)];
  return [
    actionOf.runs({
      action: { write: openContestWrite, request: { path: { id: leagueId, contestId: contest.id } } },
      label: displayString('page.contests.openToLeague'),
      testId: `${testPrefix}-open`,
    }),
    actionOf.delete({
      action: { write: deleteContestWrite, request: { path: { contestId: contest.id } }, shown: { contestName: contest.name } },
      label: displayString('page.contests.manageRowDelete'),
      testId: `${testPrefix}-delete`,
    }),
  ];
}

/** The "⋯" on a finished contest's row: the page members see, or none once its contest is gone. */
export function finishedContestRowActions(contest: FinishedContestDto, leagueCode: string): ActionData[] {
  return contest.contestId === null ? [] : [viewAsMembers(leagueCode, contest.contestId, `manage-contests-actions-${contest.id}`)];
}

function viewAsMembers(leagueCode: string, contestId: string, testPrefix: string): ActionData {
  return actionOf.goes({ label: displayString('page.contests.manageRowView'), testId: `${testPrefix}-view`, to: buildLeagueContestPath(leagueCode, contestId) });
}
