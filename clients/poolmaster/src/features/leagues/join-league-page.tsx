import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { TeamIconKey } from '@poolmaster/contract';
import { acceptInvitation } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-context';
import { getLogger } from '@/lib/logger';
import {
  Button,
  ErrorState,
  FormField,
  IconPalette,
  Input,
  LinkButton,
  LoadingState,
  Notice,
  PublicInviteJoinPage,
  SectionCard,
  Text,
  Tile,
} from '@/features/shared/ui';
import { InvitationCard } from './invitation-card';
import { describeUnusableInvitation, UNKNOWN_INVITATION } from './unusable-invitation';
import { InvitationStatusPage } from './invitation-status-page';
import {
  buildInvitePath,
  buildLeaguePath,
  rememberRecentLeagueCode,
} from './league-routing';
import { useInvitationPreviewQuery } from './use-invitation-preview-query';
import { getTeamIconOption, TEAM_ICON_OPTIONS } from '@/features/teams/team-icon-catalog';
import { TeamAvatar } from '@/features/teams/team-avatar';
import { teamReads } from '@/features/teams/use-league-squads-query';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { ApiError, extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { leagueListReads } from './use-leagues-query';

export function JoinLeaguePage() {
  const { inviteCode = '' } = useParams<{ inviteCode: string }>();
  // Keyed by the invite, so another invite starts with a fresh team name and icon.
  return <JoinLeagueByInvite inviteCode={inviteCode} key={inviteCode} />;
}

function JoinLeagueByInvite({ inviteCode }: { inviteCode: string }) {
  const logger = getLogger().child({
    feature: 'join-league-page',
  });
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  // Blank until the viewer types: a blank name keeps the one the API gave the team on joining,
  // after the member and unique in the league (#2638).
  const [teamName, setTeamName] = useState('');
  const [selectedIconKey, setSelectedIconKey] = useState<TeamIconKey>(TeamIconKey.CAPTAIN_SMILE_FIELD);
  const invitationQuery = useInvitationPreviewQuery(inviteCode);

  useEffect(() => {
    if (!invitationQuery.isError) {
      return;
    }

    logger.warn(
      {
        action: 'leagueInvite.preview.failed',
        data: {
          inviteCode,
        },
        err: invitationQuery.error,
      },
      'League invitation preview failed to load',
    );
  }, [inviteCode, invitationQuery.error, invitationQuery.isError, logger]);

  useEffect(() => {
    if (!invitationQuery.data) {
      return;
    }

    logger.info(
      {
        action: 'leagueInvite.preview.loaded',
        data: {
          inviteCode,
          leagueId: invitationQuery.data.league.id,
          leagueCode: invitationQuery.data.league.leagueCode,
          isAuthenticated,
        },
      },
      'League invitation preview loaded',
    );
  }, [inviteCode, invitationQuery.data, isAuthenticated, logger]);

  const acceptMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const nextTeamName = formText().parse(teamName);
      // One request (#3131): the join, the team's name and its icon commit together, so a refused
      // name refuses the join and the viewer can change it and try again.
      const response = await acceptInvitation({
        body: {
          inviteCode,
          ...(nextTeamName !== '' ? { teamName: nextTeamName } : {}),
          teamIconKey: selectedIconKey,
        },
      });

      return {
        membership: response.data.membership,
        leagueCode: invitationQuery.data?.league.leagueCode,
      };
    },
    onMutate: () => {
      logger.debug(
        {
          action: 'leagueInvite.accept.started',
          data: {
            inviteCode,
            hasTeamName: Boolean(formText().parse(teamName)),
            selectedIconKey,
          },
        },
        'Starting league invitation acceptance',
      );
    },
    onSuccess: ({ leagueCode }) => {
      logger.info(
        {
          action: 'leagueInvite.accept.succeeded',
          data: {
            inviteCode,
            leagueCode: leagueCode ?? null,
            selectedIconKey,
          },
        },
        'Accepted league invitation',
      );
      if (leagueCode) {
        rememberRecentLeagueCode(leagueCode);
        void navigate(buildLeaguePath(leagueCode));
      }
    },
    // The viewer joins the invitation's league with a team of their own.
    invalidates: ({ membership }) => [
      ...leagueListReads(),
      ...teamReads(membership.leagueId),
    ],
    onError: (error) => {
      const payload = {
        action: 'leagueInvite.accept.failed',
        data: {
          inviteCode,
          selectedIconKey,
        },
        err: error,
      };

      // ApiError wraps every SDK rejection (the client's error interceptor, lib/api.ts) so it is
      // always `instanceof Error`; check for it explicitly rather than
      // `error instanceof Error` to keep distinguishing an expected API
      // rejection from a genuine unexpected exception.
      if (!(error instanceof ApiError)) {
        logger.error(payload, 'League invitation acceptance failed unexpectedly');
      } else {
        logger.warn(payload, 'League invitation acceptance was rejected');
      }
    },
  });


  const selectedIcon = getTeamIconOption(selectedIconKey);
  // A link with no code is as unusable as one the server doesn't know.
  const unusableInvitation = !inviteCode || hasErrorCode(invitationQuery.error, 'LEAGUE_INVITATION_NOT_FOUND')
    ? UNKNOWN_INVITATION
    : describeUnusableInvitation(invitationQuery.data?.status);

  if (unusableInvitation) {
    return <InvitationStatusPage invitation={unusableInvitation} />;
  }

  const title = invitationQuery.data ? displayString('page.leagues.joinLeagueNamed', { name: invitationQuery.data.league.name }) : displayString('page.leagues.joinLeagueTitle');
  const invitationCard = invitationQuery.data ? (
    <InvitationCard inviteCode={invitationQuery.data.inviteCode} leagueName={invitationQuery.data.league.name} />
  ) : null;
  const invitationState = (
    <>
      {invitationQuery.isLoading ? <LoadingState body={displayString('page.leagues.joinLeagueLoadingInvitation')} size="plain" testId="join-league-invitation-loading" /> : null}
      {invitationQuery.isError ? (
        <ErrorState
          body={displayString('page.leagues.joinLeagueWeCouldNot')}
          onRetry={() => void invitationQuery.refetch()}
          size="plain"
          testId="join-league-invitation-error"
        />
      ) : null}
    </>
  );

  if (!isAuthenticated) {
    return (
      <PublicInviteJoinPage
        primaryAction={(
          <LinkButton
            data-testid="invite-sign-in"
            state={{ from: buildInvitePath(inviteCode) }}
            to="/"
          >
            {displayString('page.leagues.invitationStatusSignIn')}
          </LinkButton>
        )}
        secondaryAction={(
          <LinkButton
            data-testid="invite-create-account"
            state={{ authMode: 'register', from: buildInvitePath(inviteCode) }}
            to="/"
            variant="secondary"
          >
            {displayString('page.leagues.joinLeagueCreateAccount')}
          </LinkButton>
        )}
        testId="join-league-signed-out"
        title={title}
      >
        {invitationState}
        {invitationCard}
      </PublicInviteJoinPage>
    );
  }

  return (
    <PublicInviteJoinPage
      primaryAction={invitationQuery.data ? (
        <Button
          data-testid="invite-accept"
          disabled={acceptMutation.isPending}
          onClick={() => acceptMutation.mutate()}
          type="button"
        >
          {acceptMutation.isPending ? displayString('page.leagues.joinLeagueJoining') : displayString('page.leagues.joinLeagueJoinLeague')}
        </Button>
      ) : null}
      secondaryAction={invitationQuery.data ? (
        <LinkButton data-testid="invite-not-now" to="/welcome" variant="secondary">
          {displayString('page.leagues.joinLeagueNotNow')}
        </LinkButton>
      ) : null}
      testId="join-league-page"
      title={title}
    >
      {/* One column at every width: the page is a narrow card, so a side-by-side split
          squeezed the icon palette into tiles too small for their labels. */}
      <div className="space-y-5">
        {invitationState}
        {invitationCard}
        {/* The API refuses a join by someone already in the league (#3436): say which league, and go there. */}
        {acceptMutation.isError && invitationQuery.data && hasErrorCode(acceptMutation.error, 'LEAGUE_ALREADY_MEMBER') ? (
          <Notice
            action={(
              <LinkButton size="sm" to={buildLeaguePath(invitationQuery.data.league.leagueCode)} variant="secondary">
                {displayString('page.leagues.joinLeagueGoToLeague', { name: invitationQuery.data.league.name })}
              </LinkButton>
            )}
            data-testid="join-league-already-member"
            tone="info"
          >
            {displayString('page.leagues.joinLeagueAlreadyMember', { name: invitationQuery.data.league.name })}
          </Notice>
        ) : acceptMutation.isError ? (
          <Notice data-testid="join-league-accept-error" tone="danger">
            {extractErrorMessage(acceptMutation.error, { fallback: displayString('page.leagues.joinLeagueAcceptFailed') })}
          </Notice>
        ) : null}
        <SectionCard
          headingLevel={3}
          help={displayString('page.leagues.joinLeagueEveryMemberPlays')}
          padded
          testId="join-league-your-team"
          title={displayString('page.leagues.joinLeagueYourTeam')}
        >
          <div className="space-y-4">
            <FormField helperText={displayString('page.leagues.joinLeagueTeamNameBlank')} optional label={displayString('page.leagues.joinLeagueYourTeamName')}>
              <Input
                data-testid="join-league-team-name"
                maxLength={100}
                onChange={(event) => setTeamName(event.target.value)}
                value={teamName}
              />
            </FormField>
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium text-foreground">{displayString('page.leagues.joinLeagueYourIcon')}</legend>
              <Tile className="flex items-center gap-4" data-testid="join-league-selected-icon" padding="sm">
                <TeamAvatar iconKey={selectedIconKey} size="lg" />
                <div className="min-w-0">
                  <Text as="div" variant="caption">{displayString('page.leagues.joinLeagueSelectedIcon')}</Text>
                  <Text as="div" size="base" variant="strong">{selectedIcon.label}</Text>
                </div>
              </Tile>
              <IconPalette
                aria-label={displayString('page.leagues.joinLeagueYourIcon')}
                onSelect={setSelectedIconKey}
                optionTestIdPrefix="join-league-team-icon"
                options={TEAM_ICON_OPTIONS}
                renderOptionIcon={(icon) => <TeamAvatar iconKey={icon.key} />}
                testId="join-league-icon-palette"
                value={selectedIconKey}
              />
            </fieldset>
          </div>
        </SectionCard>
      </div>
    </PublicInviteJoinPage>
  );
}
