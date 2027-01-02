import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { ContestSummaryDto, FinishedContestDto } from '@/lib/api';
import { actionOf, type ActionData, type StatedRefusal } from '@/features/shared/ui';
import { deleteContestWrite, openContestWrite } from './contest-lifecycle-writes';

/**
 * The "⋯" on a current contest's row in Commissioner tools › Contests: open to the league and
 * delete while the API says the contest's stage takes each, and the page members see once it has
 * been opened to them. `refusal` is why the league takes no changes now, which holds both writes.
 */
export function currentContestRowActions(
  contest: ContestSummaryDto,
  { leagueCode, leagueId, refusal }: { leagueCode: string; leagueId: string; refusal: StatedRefusal | null },
): ActionData[] {
  const testPrefix = `manage-contests-actions-${contest.id}`;
  return [
    ...(contest.canOpen ? [actionOf.runs({
      action: { write: openContestWrite, request: { path: { id: leagueId, contestId: contest.id } } },
      label: displayString('page.contests.openToLeague'),
      refusal,
      testId: `${testPrefix}-open`,
    })] : [viewAsMembers(leagueCode, contest.id, testPrefix)]),
    ...(contest.canDelete ? [actionOf.delete({
      action: { write: deleteContestWrite, request: { path: { contestId: contest.id } }, shown: { contestName: contest.name } },
      refusal,
      testId: `${testPrefix}-delete`,
    })] : []),
  ];
}

/** The "⋯" on a finished contest's row: the page members see, or none once its contest is gone. */
export function finishedContestRowActions(contest: FinishedContestDto, leagueCode: string): ActionData[] {
  return contest.contestId === null ? [] : [viewAsMembers(leagueCode, contest.contestId, `manage-contests-actions-${contest.id}`)];
}

function viewAsMembers(leagueCode: string, contestId: string, testPrefix: string): ActionData {
  return actionOf.goes({ label: displayString('page.contests.manageRowView'), testId: `${testPrefix}-view`, to: pathTo('contest', { leagueCode, contestId }) });
}
