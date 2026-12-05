import { displayString } from '@poolmaster/shared/display-strings';
import { useNavigate } from 'react-router';
import { type SquadDto, deleteLeagueSquad, inactivateLeagueSquad } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { showToast } from '@/features/shared/ui';
import type { ActiveTeamDialog } from './my-team-shared';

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

      if (!response.data?.squad) {
        throwApiError(response.error, 'Team inactivation response is missing data.');
      }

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
      QueryKeys.leagues.detail(leagueCode),
      QueryKeys.leagues.list,
      QueryKeys.leagues.members(leagueId),
      QueryKeys.leagueTeamOwnerInvitations.byLeague(leagueId),
      QueryKeys.leagueTeams.byLeague(leagueId),
    ],
  });

  const deleteTeamMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const squadId = selectedTeam?.id;
      if (!squadId) {
        throw new Error(displayString('page.teams.lifecycleNothingToDelete'));
      }

      const response = await deleteLeagueSquad({
        path: { id: leagueId, squadId },
      });

      if (!response.data?.success) {
        throwApiError(response.error, 'Team deletion response is missing data.');
      }
    },
    onSuccess: () => {
      setActiveDialog(null);
      resetOwnerForms();
      void navigate(afterDeletePath);
    },
    // The league context counts the league's active teams.
    invalidates: [
      QueryKeys.leagues.detail(leagueCode),
      QueryKeys.leagueTeamOwnerInvitations.byLeague(leagueId),
      QueryKeys.leagueTeams.byLeague(leagueId),
    ],
  });

  return {
    inactivateTeamMutation,
    deleteTeamMutation,
    isPending: inactivateTeamMutation.isPending || deleteTeamMutation.isPending,
  };
}

export type MyTeamLifecycle = ReturnType<typeof useMyTeamLifecycle>;
