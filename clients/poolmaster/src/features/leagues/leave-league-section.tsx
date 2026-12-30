import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueStatus } from '@poolmaster/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { leaveLeagueMutation, type LeagueDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import {
  Button,
  ConfirmDialog,
  SectionCard,
  SectionRow,
  SectionRows,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { leagueListAfterLeagueGone, leagueListReads } from './use-leagues-query';
import { buildLeaguePath } from './league-routing';

const leaveLeagueWrite = apiWrite(leaveLeagueMutation, {
  // The API works out the list's sets again (whether the viewer still runs an active league).
  invalidates: () => leagueListReads(),
  saved: (_answer, _request, shown: { leagueName: string }) => ({ title: displayString('page.leagues.leaveLeagueLeft', { name: shown.leagueName }), tone: 'success' }),
  log: { feature: 'leave-league-section', action: 'league.leave' },
});

/**
 * Leave league: a member's one danger action. Confirming leaves, moves the member to their next
 * active league (or welcome) and says so in a toast.
 */
export function LeaveLeagueSection({ league }: { league: LeagueDto }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const isInactive = league.status !== LeagueStatus.ACTIVE;

  const leave = useWrite(leaveLeagueWrite);

  const leaveNow = async () => {
    const outcome = await leave.run({ path: { id: league.id } }, { leagueName: league.name });
    if (!outcome.saved) return;
    // The first league the selector still offers, as the API lists them (#3169).
    const remaining = await leagueListAfterLeagueGone(queryClient);
    const nextId = remaining?.offeredLeagueIds[0];
    const nextLeague = remaining?.leagues.find((candidate) => candidate.id === nextId);
    setIsDialogOpen(false);
    // With no active league left the viewer is still signed in: welcome either lands them on a
    // league they can select or shows the zero-league page.
    void navigate(nextLeague ? buildLeaguePath(nextLeague.leagueCode) : '/welcome', { replace: true });
  };

  return (
    <>
      <SectionCard testId="leave-league-section" tone="danger">
        <SectionRows>
          <SectionRow
            aside={(
              <Button
                data-testid="league-leave-open"
                disabled={isInactive}
                onClick={() => {
                  leave.reset();
                  setIsDialogOpen(true);
                }}
                size="sm"
                variant="danger"
              >
                {displayString('page.leagues.leaveLeagueLeaveLeague')}
              </Button>
            )}
            facts={isInactive
              ? displayString('page.leagues.leaveLeagueInactive')
              : displayString('page.leagues.leaveLeagueFacts')}
            name="Leave league"
          />
        </SectionRows>
      </SectionCard>

      <ConfirmDialog
        confirmLabel={displayString('page.leagues.leaveLeagueLeaveLeague')}
        confirmTestId="league-leave"
        description={displayString('page.leagues.leaveLeagueLoseAccess', { name: league.name })}
        error={leave.error !== null
          ? extractErrorMessage(leave.error, {
            fallback: displayString('page.leagues.leaveLeagueCouldNot'),
          })
          : null}
        isPending={leave.isPending}
        onCancel={() => setIsDialogOpen(false)}
        onConfirm={() => void leaveNow()}
        // Opened by its row's button, so the one change the dialog reports is a close (Escape).
        onOpenChange={() => setIsDialogOpen(false)}
        open={isDialogOpen}
        pendingLabel={displayString('page.leagues.leaveLeagueLeaving')}
        testId="league-leave-modal"
        title={displayString('page.leagues.leaveLeagueTitle', { name: league.name })}
        tone="danger"
      />
    </>
  );
}
