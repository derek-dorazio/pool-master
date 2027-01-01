import { displayString } from '@poolmaster/contract/display-strings';
import { TeamIconKey } from '@poolmaster/contract';
import { zAcceptInvitationRequest } from '@poolmaster/contract/sdk/schemas';
import { useNavigate, useParams } from 'react-router';
import { acceptInvitationMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { useAuth } from '@/features/auth/auth-context';
import { actionOf, joinForm, PublicInviteJoinPage } from '@/features/shared/ui';
import { teamIconField } from '@/features/teams/team-form';
import { teamReads } from '@/features/teams/use-league-squads-query';
import { InvitationCard } from './invitation-card';
import { buildInvitePath, buildLeaguePath, buildRefusalOfferPath, rememberRecentLeagueCode } from './league-routing';
import { endedInvitation, invitationWayBack } from './unusable-invitation';
import { invitationPreviewQueryOptions } from './use-invitation-preview-query';
import { leagueListReads } from './use-leagues-query';

const acceptInviteWrite = apiWrite(acceptInvitationMutation, {
  // The viewer joins the invitation's league with a team of their own.
  invalidates: (answer) => [
    ...leagueListReads(),
    ...teamReads(answer.membership.leagueId),
  ],
  saved: (answer) => ({ title: displayString('page.leagues.joinLeagueJoined', { name: answer.league.name }), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.joinLeagueAcceptFailed') },
  log: { feature: 'join-league-page', action: 'leagueInvite.accept' },
});

/** The team the joiner starts with: what the form asks. The invite code is the page's own. */
const zNewTeam = zAcceptInvitationRequest.pick({ teamName: true, teamIconKey: true });

/**
 * Join a league from an invite link. Signed in, the join is one request (#3131): the joining, the
 * team's name and its icon commit together, so a refused name refuses the join and the viewer can
 * change it and try again. Signed out, the invitation shows with the two ways in, which come back here.
 */
export function JoinLeaguePage() {
  const { inviteCode = '' } = useParams<{ inviteCode: string }>();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const page = {
    ended: endedInvitation,
    failed: displayString('page.leagues.joinLeagueWeCouldNot'),
    loading: displayString('page.leagues.joinLeagueLoadingInvitation'),
    reads: invitationPreviewQueryOptions(inviteCode),
    testId: 'join-league',
    title: ({ league }: { league: { name: string } }) => displayString('page.leagues.joinLeagueNamed', { name: league.name }),
    wayBack: invitationWayBack(isAuthenticated),
  };
  if (!isAuthenticated) {
    const from = buildInvitePath(inviteCode);
    return (
      <PublicInviteJoinPage
        {...page}
        key={inviteCode}
        // Most people who follow an invite have no account yet, so that way in comes first.
        actions={() => [
          actionOf.goes({
            label: displayString('page.leagues.joinLeagueCreateAccount'),
            state: { authMode: 'register', from },
            testId: 'invite-create-account',
            to: '/',
          }),
          actionOf.goes({ label: displayString('page.leagues.invitationStatusSignIn'), state: { from }, testId: 'invite-sign-in', to: '/' }),
        ]}
      >
        {({ league }) => <InvitationCard inviteCode={inviteCode} leagueName={league.name} />}
      </PublicInviteJoinPage>
    );
  }
  return (
    <PublicInviteJoinPage
      {...page}
      form={({ league }) => joinForm({
        schema: zNewTeam,
        write: acceptInviteWrite,
        cancelTo: '/welcome',
        creates: displayString('page.leagues.joinLeagueJoinLeague'),
        fields: (field) => [
          field.text('teamName', {
            label: displayString('page.leagues.joinLeagueYourTeamName'),
            helperText: displayString('page.leagues.joinLeagueTeamNameBlank'),
          }),
          field.icon('teamIconKey', teamIconField({ isViewerOwn: true })),
        ],
        help: displayString('page.leagues.joinLeagueEveryMemberPlays'),
        offerTo: (offer) => buildRefusalOfferPath(offer, league.leagueCode),
        request: (values) => ({ body: { ...values, inviteCode } }),
        testId: 'join-league-team',
        then: () => {
          rememberRecentLeagueCode(league.leagueCode);
          void navigate(buildLeaguePath(league.leagueCode));
        },
        title: displayString('page.leagues.joinLeagueYourTeam'),
        values: { teamName: '', teamIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD },
      })}
      // Another invite starts again with nothing typed.
      key={inviteCode}
    >
      {({ league }) => <InvitationCard inviteCode={inviteCode} leagueName={league.name} />}
    </PublicInviteJoinPage>
  );
}
