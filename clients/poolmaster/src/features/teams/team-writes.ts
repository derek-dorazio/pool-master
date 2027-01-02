import { displayString } from '@poolmaster/contract/display-strings';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { inactivateLeagueSquadMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';

/** What the question about one team needs: its name. */
type TeamShown = { teamName: string };

/** Makes a team inactive, after asking: its owners leave the league. */
export const inactivateTeamWrite = apiWrite(inactivateLeagueSquadMutation, {
  // Inactivating ends the owners' league memberships, so the league's member list and its
  // context (member count, and the viewer's own membership if it was their team) change too.
  invalidates: (_answer, { path }) => [
    ...leagueContextReadsOfEveryLeague(),
    ...leagueListReads(),
    ...leagueMemberReads(path.id),
    ...teamOwnerInvitationReads(path.id),
    ...teamReads(path.id),
  ],
  asks: {
    title: (_request, { teamName }: TeamShown) => displayString('page.teams.manageTeamInactivate', { team: teamName }),
    sentence: (_request, { teamName }: TeamShown) => displayString('page.teams.lifecycleInactivateDesc', { team: teamName }),
    confirmLabel: displayString('page.teams.lifecycleInactivate'),
    tone: 'danger',
  },
  saved: (answer) => ({
    title: displayString('page.teams.lifecycleNowInactive', { team: answer.squad.name }),
    description: displayString('page.teams.lifecycleOwnersRemoved'),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.teams.teamPageFallback') },
  log: { feature: 'team-writes', action: 'team.inactivate' },
});
