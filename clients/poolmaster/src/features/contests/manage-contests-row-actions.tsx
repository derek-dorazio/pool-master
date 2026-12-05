import { displayString } from '@poolmaster/shared/display-strings';
import { ContestStatus } from '@poolmaster/shared/domain';
import { useState } from 'react';
import type { ContestDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { RowActionsMenu, type RowAction } from '@/features/shared/ui';
import { DeleteContestDialog } from './delete-contest-dialog';
import { OpenContestFromListDialog } from './open-contest-from-list-dialog';

type RowDialog = 'open' | 'delete' | null;

/**
 * The "⋯" on a contest's row in Commissioner tools › Contests: a contest still in setup opens to
 * the league or is deleted from here, each after its question; one members can see opens the
 * page they see.
 */
export function ManageContestsRowActions({
  contest,
  isLeagueActive,
  leagueCode,
  leagueId,
}: {
  contest: ContestDto;
  isLeagueActive: boolean;
  leagueCode: string;
  leagueId: string;
}) {
  const [dialog, setDialog] = useState<RowDialog>(null);
  const isNotOpen = contest.status === ContestStatus.DRAFT;
  const testPrefix = `manage-contests-actions-${contest.id}`;

  const actions: RowAction[] = isNotOpen
    ? isLeagueActive
      ? [
          { label: displayString('page.contests.openToLeague'), onSelect: () => setDialog('open'), testId: `${testPrefix}-open` },
          { label: displayString('page.contests.manageRowDelete'), onSelect: () => setDialog('delete'), testId: `${testPrefix}-delete`, tone: 'danger' },
        ]
      : []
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
