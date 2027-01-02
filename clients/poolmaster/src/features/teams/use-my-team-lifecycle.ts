import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { type SquadDto, deleteLeagueSquadMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import type { ActiveTeamDialog } from './my-team-shared';
import { inactivateTeamWrite } from './team-writes';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';

const deleteTeamWrite = apiWrite(deleteLeagueSquadMutation, {
  // The league context counts the league's active teams.
  invalidates: (_answer, request) => [
    ...leagueContextReadsOfEveryLeague(),
    ...teamOwnerInvitationReads(request.path.id),
    ...teamReads(request.path.id),
  ],
  // The answer names no team, so the dialog that was confirmed hands over its name.
  saved: (_answer, _request, shown: { teamName: string }) => ({
    title: displayString('page.teams.lifecycleDeleted', { team: shown.teamName }),
    tone: 'success',
  }),
  log: { feature: 'use-my-team-lifecycle', action: 'team.delete' },
});

/**
 * Inactivate and delete for Commissioner tools › Manage team. Inactivating closes its dialog;
 * delete leaves the page.
 */
export function useMyTeamLifecycle({
  leagueId,
  setActiveDialog,
  resetOwnerForms,
  afterDeletePath,
}: {
  leagueId: string;
  setActiveDialog: (dialog: ActiveTeamDialog) => void;
  resetOwnerForms: () => void;
  /** Where the page goes once its team is deleted. */
  afterDeletePath: string;
}) {
  const navigate = useNavigate();
  const inactivate = useWrite(inactivateTeamWrite);
  const remove = useWrite(deleteTeamWrite);

  async function inactivateTeam(team: Pick<SquadDto, 'id' | 'name'>) {
    const outcome = await inactivate.run({ path: { id: leagueId, squadId: team.id } }, { teamName: team.name });
    if (outcome.saved) {
      setActiveDialog(null);
      resetOwnerForms();
    }
  }

  async function deleteTeam(team: Pick<SquadDto, 'id' | 'name'>) {
    const outcome = await remove.run({ path: { id: leagueId, squadId: team.id } }, { teamName: team.name });
    if (outcome.saved) {
      setActiveDialog(null);
      resetOwnerForms();
      void navigate(afterDeletePath);
    }
  }

  return {
    inactivateTeam,
    isInactivating: inactivate.isPending,
    inactivateError: inactivate.error,
    deleteTeam,
    isDeleting: remove.isPending,
    deleteError: remove.error,
    /** Forgets a refusal: the next opening of either dialog starts clean. */
    clearErrors: () => {
      inactivate.reset();
      remove.reset();
    },
    isPending: inactivate.isPending || remove.isPending,
  };
}

export type MyTeamLifecycle = ReturnType<typeof useMyTeamLifecycle>;
