import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { type SquadDto, deleteLeagueSquad, inactivateLeagueSquad } from '@/lib/api';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { showToast } from '@/features/shared/ui';
import type { ActiveTeamDialog } from './my-team-shared';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { leagueContextReads } from '@/features/leagues/league-cache';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';

/**
 * Inactivate and delete for Commissioner tools › Manage team. Inactivating closes its dialog and
 * confirms with a toast; delete leaves the page.
 */
export function useMyTeamLifecycle({
  leagueId,
  leagueCode,
  selectedTeam,
  setActiveDialog,
  resetOwnerForms,
  afterDeletePath,
}: {
  leagueId: string;
  leagueCode: string;
  selectedTeam: SquadDto | null;
  setActiveDialog: (dialog: ActiveTeamDialog) => void;
  resetOwnerForms: () => void;
  /** Where the page goes once its team is deleted. */
  afterDeletePath: string;
}) {
  const navigate = useNavigate();

  const inactivateTeamMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const squadId = selectedTeam?.id;
      if (!squadId) {
        throw new Error(displayString('page.teams.lifecycleNothingToInactivate'));
      }

      const response = await inactivateLeagueSquad({
        path: { id: leagueId, squadId },
      });

      return response.data.squad;
    },
    onSuccess: (team) => {
      setActiveDialog(null);
      showToast({
        title: displayString('page.teams.lifecycleNowInactive', { team: team.name }),
        description: displayString('page.teams.lifecycleOwnersRemoved'),
        tone: 'success',
      });
      resetOwnerForms();
    },
    // Inactivating ends the owners' league memberships, so the league's member list and its
    // context (member count, and the viewer's own membership if it was their team) change too.
    invalidates: [
      ...leagueContextReads(leagueCode),
      ...leagueListReads(),
      ...leagueMemberReads(leagueId),
      ...teamOwnerInvitationReads(leagueId),
      ...teamReads(leagueId),
    ],
  });

  const deleteTeamMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const squadId = selectedTeam?.id;
      if (!squadId) {
        throw new Error(displayString('page.teams.lifecycleNothingToDelete'));
      }

      await deleteLeagueSquad({
        path: { id: leagueId, squadId },
      });

    },
    onSuccess: () => {
      setActiveDialog(null);
      resetOwnerForms();
      void navigate(afterDeletePath);
    },
    // The league context counts the league's active teams.
    invalidates: [
      ...leagueContextReads(leagueCode),
      ...teamOwnerInvitationReads(leagueId),
      ...teamReads(leagueId),
    ],
  });

  return {
    inactivateTeamMutation,
    deleteTeamMutation,
    isPending: inactivateTeamMutation.isPending || deleteTeamMutation.isPending,
  };
}

export type MyTeamLifecycle = ReturnType<typeof useMyTeamLifecycle>;
