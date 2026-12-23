import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueStatus } from '@poolmaster/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { leaveLeague, type LeagueDto } from '@/lib/api';
import {
  Button,
  ConfirmDialog,
  SectionCard,
  SectionRow,
  SectionRows,
  showToast,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { type LeagueListCache, removeLeague } from './league-cache';
import { leagueListReads } from './use-leagues-query';
import { buildLeaguePath } from './league-routing';
import { listLeaguesQueryKey } from '@/lib/api';

/**
 * Leave league: a member's one danger action. Confirming leaves, moves the member to their next
 * active league (or welcome) and says so in a toast.
 */
export function LeaveLeagueSection({ league }: { league: LeagueDto }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const isInactive = league.status !== LeagueStatus.ACTIVE;

  const leaveMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await leaveLeague({ path: { id: league.id } });
      return response.data;
    },
    onSuccess: () => {
      const remaining = queryClient.setQueryData<LeagueListCache>(listLeaguesQueryKey(), (current) =>
        removeLeague(current, league.id),
      );
      // The first league the selector still offers, as the API listed them (#3169).
      const nextId = remaining?.offeredLeagueIds[0];
      const nextLeague = remaining?.leagues.find((candidate) => candidate.id === nextId);

      setIsDialogOpen(false);
      showToast({ title: displayString('page.leagues.leaveLeagueLeft', { name: league.name }), tone: 'success' });
      // With no active league left the viewer is still signed in: welcome either lands them on a
      // league they can select or shows the zero-league page.
      void navigate(nextLeague ? buildLeaguePath(nextLeague.leagueCode) : '/welcome', { replace: true });
    },
    // The API works out the list's sets again (whether the viewer still runs an active league).
    invalidates: leagueListReads(),
  });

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
                  leaveMutation.reset();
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
        error={leaveMutation.isError
          ? extractErrorMessage(leaveMutation.error, {
            fallback: displayString('page.leagues.leaveLeagueCouldNot'),
          })
          : null}
        isPending={leaveMutation.isPending}
        onCancel={() => setIsDialogOpen(false)}
        onConfirm={() => leaveMutation.mutate()}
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
