import { displayString } from '@poolmaster/contract/display-strings';
import { AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { signUpWithDisplayPreferences } from '@/features/auth/signup-display-preferences';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import {
  acceptTeamOwnerInvitationMutation,
  getUserOptions,
  registerWithTeamOwnerInvitation,
  type RegisterWithTeamOwnerInvitationRequest,
} from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';

/** A signed-in person accepts a co-owner invitation. */
export const acceptTeamInviteWrite = apiWrite(acceptTeamOwnerInvitationMutation, {
  // The invitee joins the invitation's league and its team, and the invitation is accepted.
  invalidates: (answer) => [
    ...leagueListReads(),
    ...teamReads(answer.invitation.leagueId),
    ...teamOwnerInvitationReads(answer.invitation.leagueId),
  ],
  saved: (answer) => ({ title: displayString('page.teams.joinTeamJoined', { team: answer.invitation.team.name }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.joinTeamWeCouldNot2') },
  log: { feature: 'join-team-owner-page', action: 'teamInvite.accept' },
});

/** The form's account, with the time zone it starts from the browser's and always sends. */
type NewAccount = Omit<RegisterWithTeamOwnerInvitationRequest, 'locale' | 'timezone'> & { timezone: string };

/**
 * A visitor with no account registers against the invitation (#217): one request makes the
 * account, joins the league and the team, and signs them in. Sent through the sign-up's own
 * helper, which adds the browser's locale and sends again without a zone or locale the server refuses.
 */
export const registerWithTeamInviteWrite = apiWrite(
  () => ({
    mutationFn: ({ body: { timezone, ...account } }: { body: NewAccount }) =>
      signUpWithDisplayPreferences(timezone, async (preferences) => {
        const { data } = await registerWithTeamOwnerInvitation({ body: { ...account, ...preferences }, throwOnError: true });
        return data;
      }),
  }),
  {
    // The answer signs them in. Nothing read before that holds the league's teams, so only the leagues list goes stale.
    caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
    invalidates: () => leagueListReads(),
    saved: () => ({ title: displayString('page.teams.joinTeamAccountCreated'), tone: 'success' }),
    refused: { fallback: displayString('page.auth.signUpWeCouldNot') },
    log: { feature: 'join-team-owner-page', action: 'teamInvite.register' },
  },
);
