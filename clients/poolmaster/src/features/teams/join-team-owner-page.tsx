import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router';
import { acceptTeamOwnerInvitationMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { useAuth } from '@/features/auth/auth-context';
import { SignUpForm } from '@/features/auth/sign-up-form';
import { InvitationCard } from '@/features/leagues/invitation-card';
import { describeUnusableInvitation, UNKNOWN_INVITATION } from '@/features/leagues/unusable-invitation';
import { InvitationStatusPage } from '@/features/leagues/invitation-status-page';
import {
  ErrorState,
  LinkButton,
  LoadingState,
  Notice,
  PublicInviteJoinPage,
  SectionCard,
} from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import {
  buildLeaguePath,
  buildLeagueTeamPath,
  buildTeamInvitePath,
  rememberRecentLeagueCode,
} from '@/features/leagues/league-routing';
import { useTeamOwnerInvitationPreviewQuery } from './use-team-owner-invitation-preview-query';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { leagueListReads } from '@/features/leagues/use-leagues-query';

const acceptTeamInviteWrite = apiWrite(acceptTeamOwnerInvitationMutation, {
  // The invitee joins the invitation's league and its team, and the invitation is accepted.
  invalidates: (answer) => [
    ...leagueListReads(),
    ...teamReads(answer.invitation.leagueId),
    ...teamOwnerInvitationReads(answer.invitation.leagueId),
  ],
  saved: (answer) => ({ title: displayString('page.teams.joinTeamJoined', { team: answer.invitation.team.name }), tone: 'success' }),
  log: { feature: 'join-team-owner-page', action: 'teamInvite.accept' },
});

export function JoinTeamOwnerPage() {
  // Memoised: `child()` returns a new logger on every call, and the effects below depend on it,
  // so a logger built during render re-ran them — re-logging the invitation — on every render.
  const logger = useMemo(() => getLogger().child({
    feature: 'join-team-owner-page',
  }), []);
  const { inviteCode = '' } = useParams<{ inviteCode: string }>();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const invitationQuery = useTeamOwnerInvitationPreviewQuery(inviteCode);

  useEffect(() => {
    if (!invitationQuery.isError) {
      return;
    }

    logger.warn(
      {
        action: 'teamInvite.preview.failed',
        data: {
          inviteCode,
        },
        err: invitationQuery.error,
      },
      'Team-owner invitation preview failed to load',
    );
  }, [inviteCode, invitationQuery.error, invitationQuery.isError, logger]);

  useEffect(() => {
    if (!invitationQuery.data) {
      return;
    }

    logger.info(
      {
        action: 'teamInvite.preview.loaded',
        data: {
          inviteCode,
          leagueCode: invitationQuery.data.league.leagueCode,
          teamId: invitationQuery.data.team.id,
          isAuthenticated,
        },
      },
      'Team-owner invitation preview loaded',
    );
  }, [inviteCode, invitationQuery.data, isAuthenticated, logger]);

  /**
   * #217 — register and join in one request. `acceptTeamOwnerInvitation` needs a session, so an
   * invited stranger signs up here against the invitation, which joins them to the league and
   * the team and returns a session.
   */
  function handleRegistered() {
    const leagueCode = invitationQuery.data?.league.leagueCode;
    if (leagueCode) {
      rememberRecentLeagueCode(leagueCode);
      void navigate(buildLeagueTeamPath(leagueCode), { replace: true });
    }
  }

  const accept = useWrite(acceptTeamInviteWrite);

  async function acceptInvitation() {
    const outcome = await accept.run({ body: { inviteCode } });
    const leagueCode = invitationQuery.data?.league.leagueCode;
    if (outcome.saved && leagueCode) {
      rememberRecentLeagueCode(leagueCode);
      void navigate(buildLeagueTeamPath(leagueCode));
    }
  }

  // A link with no code is as unusable as one the server doesn't know.
  const unusableInvitation = !inviteCode || hasErrorCode(invitationQuery.error, 'SQUAD_OWNER_INVITATION_NOT_FOUND')
    ? UNKNOWN_INVITATION
    : describeUnusableInvitation(invitationQuery.data?.status);

  if (unusableInvitation) {
    return <InvitationStatusPage invitation={unusableInvitation} />;
  }

  const invitation = invitationQuery.data;
  const title = invitation ? displayString('page.teams.joinTeamIn', { team: invitation.team.name, league: invitation.league.name }) : displayString('page.teams.joinTeamJoinTeam');
  const invitationCard = invitation ? (
    <InvitationCard
      inviteCode={invitation.inviteCode}
      leagueName={invitation.league.name}
      team={invitation.team}
    />
  ) : null;
  const invitationState = (
    <>
      {invitationQuery.isLoading ? <LoadingState body={displayString('page.teams.joinTeamLoadingInvitation')} size="plain" testId="team-owner-invite-loading" /> : null}
      {invitationQuery.isError ? (
        <ErrorState
          body={displayString('page.teams.joinTeamWeCouldNot')}
          onRetry={() => void invitationQuery.refetch()}
          size="plain"
          testId="team-owner-invite-error"
        />
      ) : null}
    </>
  );

  if (!isAuthenticated) {
    // #217: not a dead end. The registration form completes the join in one step.
    return (
      <PublicInviteJoinPage
        secondaryAction={(
          <LinkButton
            data-testid="team-invite-sign-in"
            state={{ from: buildTeamInvitePath(inviteCode) }}
            to="/"
            variant="secondary"
          >
            {displayString('page.teams.joinTeamIAlreadyHave')}
          </LinkButton>
        )}
        testId="team-owner-invite-signed-out"
        title={title}
      >
        <div className="space-y-5">
          {invitationState}
          {invitationCard}
          {invitation ? (
            <SectionCard
              headingLevel={3}
              help={displayString('page.teams.joinTeamYourAccountUses')}
              padded
              testId="team-invite-register"
              title={displayString('page.teams.joinTeamCreateYourAccount')}
            >
              <SignUpForm
                onRegistered={handleRegistered}
                pendingLabel={displayString('page.teams.joinTeamCreatingYourAccount')}
                submitLabel={displayString('page.teams.joinTeamCreateAccountAnd')}
                mode={{ kind: 'teamInvite', inviteCode }}
              />
            </SectionCard>
          ) : null}
        </div>
      </PublicInviteJoinPage>
    );
  }

  return (
    <PublicInviteJoinPage
      primaryAction={invitation ? {
        disabled: false,
        isBusy: accept.isPending,
        label: accept.isPending ? displayString('page.teams.joinTeamJoining') : displayString('page.teams.joinTeamJoinAsCo'),
        onClick: () => void acceptInvitation(),
        testId: 'team-invite-accept',
      } : null}
      secondaryAction={invitation ? (
        <LinkButton
          data-testid="team-invite-not-now"
          to={buildLeaguePath(invitation.league.leagueCode)}
          variant="secondary"
        >
          {displayString('page.teams.joinTeamNotNow')}
        </LinkButton>
      ) : null}
      refusal={accept.error ? (
        <Notice data-testid="team-owner-invite-accept-error" tone="danger">
          {extractErrorMessage(accept.error, { fallback: displayString('page.teams.joinTeamWeCouldNot2') })}
        </Notice>
      ) : null}
      testId="team-owner-invite-page"
      title={title}
    >
      <div className="space-y-5">
        {invitationState}
        {invitationCard}
      </div>
    </PublicInviteJoinPage>
  );
}
