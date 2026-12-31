import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate, useParams } from 'react-router';
import { acceptTeamOwnerInvitationMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { useAuth } from '@/features/auth/auth-context';
import { SignUpForm } from '@/features/auth/sign-up-form';
import { InvitationCard } from '@/features/leagues/invitation-card';
import { buildLeaguePath, buildLeagueTeamPath, buildTeamInvitePath, rememberRecentLeagueCode } from '@/features/leagues/league-routing';
import { endedInvitation, invitationWayBack } from '@/features/leagues/unusable-invitation';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { actionOf, LinkButton, PublicInviteJoinPage, SectionCard } from '@/features/shared/ui';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationPreviewQueryOptions } from './use-team-owner-invitation-preview-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';

const acceptTeamInviteWrite = apiWrite(acceptTeamOwnerInvitationMutation, {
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

type Invitation = { league: { leagueCode: string; name: string }; team: Parameters<typeof InvitationCard>[0]['team'] & { name: string } };

/**
 * Join a team as its co-owner from an invite link. Signed in, it is one press. Signed out, the
 * visitor registers here against the invitation (#217), which joins them to the league and the
 * team in one request: accepting needs a session, so sending them away to register was a dead end.
 */
export function JoinTeamOwnerPage() {
  const { inviteCode = '' } = useParams<{ inviteCode: string }>();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const page = {
    ended: endedInvitation,
    failed: displayString('page.teams.joinTeamWeCouldNot'),
    loading: displayString('page.teams.joinTeamLoadingInvitation'),
    reads: teamOwnerInvitationPreviewQueryOptions(inviteCode),
    testId: 'join-team',
    title: ({ league, team }: Invitation) => displayString('page.teams.joinTeamIn', { team: team.name, league: league.name }),
    wayBack: invitationWayBack(isAuthenticated),
  };
  const openTeam = (leagueCode: string, options?: { replace: boolean }) => {
    rememberRecentLeagueCode(leagueCode);
    void navigate(buildLeagueTeamPath(leagueCode), options);
  };
  const card = ({ league, team }: Invitation) => <InvitationCard inviteCode={inviteCode} leagueName={league.name} team={team} />;

  if (!isAuthenticated) {
    return (
      <PublicInviteJoinPage
        {...page}
        handWiredForm={({ league }) => (
          <>
            <SectionCard
              headingLevel={3}
              help={displayString('page.teams.joinTeamYourAccountUses')}
              padded
              testId="team-invite-register"
              title={displayString('page.teams.joinTeamCreateYourAccount')}
            >
              <SignUpForm
                onRegistered={() => openTeam(league.leagueCode, { replace: true })}
                pendingLabel={displayString('page.teams.joinTeamCreatingYourAccount')}
                submitLabel={displayString('page.teams.joinTeamCreateAccountAnd')}
                mode={{ kind: 'teamInvite', inviteCode }}
              />
            </SectionCard>
            <LinkButton
              data-testid="team-invite-sign-in"
              state={{ from: buildTeamInvitePath(inviteCode) }}
              to="/"
              variant="secondary"
            >
              {displayString('page.teams.joinTeamIAlreadyHave')}
            </LinkButton>
          </>
        )}
      >
        {card}
      </PublicInviteJoinPage>
    );
  }
  return (
    <PublicInviteJoinPage
      {...page}
      actions={({ league }) => [
        actionOf.runs({
          label: displayString('page.teams.joinTeamJoinAsCo'),
          action: { write: acceptTeamInviteWrite, request: { body: { inviteCode } }, then: () => openTeam(league.leagueCode) },
          testId: 'team-invite-accept',
        }),
        actionOf.goes({ label: displayString('page.teams.joinTeamNotNow'), testId: 'team-invite-not-now', to: buildLeaguePath(league.leagueCode) }),
      ]}
    >
      {card}
    </PublicInviteJoinPage>
  );
}
