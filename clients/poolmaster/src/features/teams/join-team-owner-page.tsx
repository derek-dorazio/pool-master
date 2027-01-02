import { displayString } from '@poolmaster/contract/display-strings';
import { zRegisterWithTeamOwnerInvitationRequest } from '@poolmaster/contract/sdk/schemas';
import { useNavigate, useParams } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { InvitationCard } from '@/features/leagues/invitation-card';
import { buildLeaguePath, buildLeagueTeamPath, buildTeamInvitePath, rememberRecentLeagueCode } from '@/features/leagues/league-routing';
import { endedInvitation, invitationWayBack } from '@/features/leagues/unusable-invitation';
import { actionOf, browserTimeZone, joinForm, PublicInviteJoinPage } from '@/features/shared/ui';
import { acceptTeamInviteWrite, registerWithTeamInviteWrite } from './join-team-writes';
import { teamOwnerInvitationPreviewQueryOptions } from './use-team-owner-invitation-preview-query';

/** The account the form asks for. Its email is the invited one, which only the API knows, and the invite code is the page's own. */
const zNewAccount = zRegisterWithTeamOwnerInvitationRequest
  .pick({ firstName: true, lastName: true, username: true, password: true, timezone: true })
  .required({ timezone: true });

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

  // Both pages have the code as their key: another invite starts again with nothing typed, and signing in does not.
  if (!isAuthenticated) {
    return (
      <PublicInviteJoinPage
        {...page}
        form={({ league }) => joinForm({
          schema: zNewAccount,
          write: registerWithTeamInviteWrite,
          creates: displayString('page.teams.joinTeamCreateAccountAnd'),
          fields: (field) => [
            field.text('firstName', { label: displayString('page.auth.signUpFirstName'), autoComplete: 'given-name' }),
            field.text('lastName', { label: displayString('page.auth.signUpLastName'), autoComplete: 'family-name' }),
            field.text('username', { label: displayString('page.auth.signUpUsername'), autoComplete: 'username' }),
            field.password('password', {
              label: displayString('page.auth.authHomePassword'),
              autoComplete: 'new-password',
              confirm: { label: displayString('page.auth.signUpConfirmPassword') },
            }),
            field.timeZone('timezone', { label: displayString('page.auth.signUpTimeZone'), help: displayString('page.auth.signUpDatesAndTimes') }),
          ],
          help: displayString('page.teams.joinTeamYourAccountUses'),
          otherWay: { label: displayString('page.teams.joinTeamIAlreadyHave'), to: '/', state: { from: buildTeamInvitePath(inviteCode) } },
          request: (values) => ({ body: { ...values, inviteCode } }),
          testId: 'team-invite-register',
          then: () => openTeam(league.leagueCode, { replace: true }),
          title: displayString('page.teams.joinTeamCreateYourAccount'),
          values: { firstName: '', lastName: '', username: '', password: '', timezone: browserTimeZone() },
        })}
        key={inviteCode}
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
      key={inviteCode}
    >
      {card}
    </PublicInviteJoinPage>
  );
}
