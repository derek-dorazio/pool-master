import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus } from '@poolmaster/contract';
import type { ContestSummaryDto, FinishedContestDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { RowActionsMenu, writingRow, type RowAction } from '@/features/shared/ui';
import { deleteContestWrite, openContestWrite } from './contest-lifecycle-writes';

/**
 * The "⋯" on a contest's row in Commissioner tools › Contests: a contest still in setup opens to
 * the league or is deleted from here, each after the question its write asks; one members can see opens the
 * page they see. Whether the league takes the change is the API's (an inactive league refuses it,
 * #2692), and the question shows its answer.
 */
export function ManageContestsRowActions({
  contest,
  leagueCode,
  leagueId,
}: {
  contest: ContestSummaryDto;
  leagueCode: string;
  leagueId: string;
}) {
  const isNotOpen = contest.status === ContestStatus.DRAFT;
  const testPrefix = `manage-contests-actions-${contest.id}`;

  const actions: RowAction[] = isNotOpen
    ? [
        writingRow({
          action: { write: openContestWrite, request: { path: { id: leagueId, contestId: contest.id } } },
          label: displayString('page.contests.openToLeague'),
          testId: `${testPrefix}-open`,
        }),
        writingRow({
          action: { write: deleteContestWrite, request: { path: { contestId: contest.id } }, shown: { contestName: contest.name } },
          label: displayString('page.contests.manageRowDelete'),
          testId: `${testPrefix}-delete`,
          tone: 'danger',
        }),
      ]
    : [{ label: displayString('page.contests.manageRowView'), testId: `${testPrefix}-view`, to: buildLeagueContestPath(leagueCode, contest.id) }];

  return <RowActionsMenu actions={actions} label={displayString('page.contests.manageRowActions', { contest: contest.name })} testId={testPrefix} />;
}

/** The "⋯" on a finished contest's row: the page members see, or none once its contest is gone. */
export function FinishedContestRowActions({ leagueCode, result }: { leagueCode: string; result: FinishedContestDto }) {
  if (result.contestId === null) return null;
  const testPrefix = `manage-contests-actions-${result.id}`;
  return (
    <RowActionsMenu
      actions={[{ label: displayString('page.contests.manageRowView'), testId: `${testPrefix}-view`, to: buildLeagueContestPath(leagueCode, result.contestId) }]}
      label={displayString('page.contests.manageRowActions', { contest: result.name })}
      testId={testPrefix}
    />
  );
}
