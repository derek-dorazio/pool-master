import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus } from '@poolmaster/contract';
import { useState } from 'react';
import type { ContestSummaryDto, FinishedContestDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { RowActionsMenu, type RowAction } from '@/features/shared/ui';
import { DeleteContestDialog } from './delete-contest-dialog';
import { OpenContestFromListDialog } from './open-contest-from-list-dialog';

type RowDialog = 'open' | 'delete' | null;

/**
 * The "⋯" on a contest's row in Commissioner tools › Contests: a contest still in setup opens to
 * the league or is deleted from here, each after its question; one members can see opens the
 * page they see. Whether the league takes the change is the API's (an inactive league refuses it,
 * #2692), and the dialog shows its answer.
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
  const [dialog, setDialog] = useState<RowDialog>(null);
  const isNotOpen = contest.status === ContestStatus.DRAFT;
  const testPrefix = `manage-contests-actions-${contest.id}`;

  const actions: RowAction[] = isNotOpen
    ? [
        { label: displayString('page.contests.openToLeague'), onSelect: () => setDialog('open'), testId: `${testPrefix}-open` },
        { label: displayString('page.contests.manageRowDelete'), onSelect: () => setDialog('delete'), testId: `${testPrefix}-delete`, tone: 'danger' },
      ]
    : [{ label: displayString('page.contests.manageRowView'), testId: `${testPrefix}-view`, to: buildLeagueContestPath(leagueCode, contest.id) }];
  const setDialogOpen = (which: Exclude<RowDialog, null>) => (open: boolean) => setDialog(open ? which : null);

  return (
    <>
      <RowActionsMenu actions={actions} label={displayString('page.contests.manageRowActions', { contest: contest.name })} testId={testPrefix} />
      {isNotOpen ? (
        <>
          <OpenContestFromListDialog
            contest={contest}
            onOpenChange={setDialogOpen('open')}
            open={dialog === 'open'}
          />
          <DeleteContestDialog
            contestId={contest.id}
            contestName={contest.name}
            leagueCode={leagueCode}
            leagueId={leagueId}
            onOpenChange={setDialogOpen('delete')}
            open={dialog === 'delete'}
          />
        </>
      ) : null}
    </>
  );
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
