import { displayString } from '@poolmaster/shared/display-strings';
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
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { type LeagueListCache, removeLeague } from './league-cache';
import { buildLeaguePath } from './league-routing';

/**
 * Leave league: a member's one danger action. Confirming leaves, moves the member to their next
 * active league (or welcome) and says so in a toast.
 */
export function LeaveLeagueSection({ league }: { league: LeagueDto }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const isInactive = !league.isActive;

  const leaveMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await leaveLeague({ path: { id: league.id } });
      if (!response.data) {
        throwApiError(response.error, 'Leave league response is missing data.');
      }
      return response.data;
    },
    onSuccess: () => {
      const remainingLeagues = queryClient.setQueryData<LeagueListCache>(QueryKeys.leagues.list, (current) =>
        removeLeague(current, league.id),
      )?.leagues ?? [];
      const nextLeague = remainingLeagues.find((candidate) => candidate.isActive);

      setIsDialogOpen(false);
      showToast({ title: displayString('page.leagues.leaveLeagueLeft', { name: league.name }), tone: 'success' });
      // With no active league left the viewer is still signed in: welcome either lands them on a
      // league they can select or shows the zero-league page.
      void navigate(nextLeague ? buildLeaguePath(nextLeague.leagueCode) : '/welcome', { replace: true });
    },
    invalidates: [],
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
