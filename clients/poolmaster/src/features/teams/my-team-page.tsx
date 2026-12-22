import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueStatus } from '@poolmaster/contract';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { buildLeagueTeamEditPath, buildLeagueTeamsPath } from '@/features/leagues/league-routing';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { LeaveLeagueSection } from '@/features/leagues/leave-league-section';
import { SquadHistorySection } from '@/features/championships/squad-history-section';
import {
  Notice,
  EmptyState,
  ErrorState,
  PageHeader,
  LinkButton,
  LoadingState,
  PendingPage,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { CreateTeamForm } from './create-team-form';
import { PastContestsSection } from './past-contests-section';
import { YourEntriesSection } from './your-entries-section';
import { TeamAvatar } from './team-avatar';
import { teamPageFallbackError } from './my-team-shared';
import { formatOwnerCount } from './team-directory';
import { TeamOwnersSection } from './team-owners-section';
import { useLeagueSquadQuery } from './use-league-squad-query';
import { useMyTeamOwners } from './use-my-team-owners';

/**
 * Yours: the viewer's own team in this league, and nothing else: its name and icon with Edit team,
 * then its entries in the current contests and the contests it has finished (#1763), then its
 * year in the championship and cups (#872), then its owners, and Leave league as the member's one
 * danger action. The league's all-years view lives on Championships, not here (#1544); every
 * current contest, entered or not, is on League Home. A member with no team yet creates one here.
 */
export function MyTeamPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const logger = getLogger().child({ feature: 'my-team-page' });
  const { query: leagueQuery, league, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const myTeamQuery = useLeagueSquadQuery(leagueId, viewer.mySquadId);
  const myTeam = myTeamQuery.data ?? null;
  const owners = useMyTeamOwners({ leagueCode, leagueId, selectedTeam: myTeam });

  useEffect(() => {
    if (!leagueQuery.isError) {
      return;
    }

    logger.warn(
      { action: 'team.league.failed', data: { leagueCode }, err: leagueQuery.error },
      'My team page failed to load league context',
    );
  }, [leagueCode, leagueQuery.error, leagueQuery.isError, logger]);

  const leagueContext = useLeagueContextGuard(leagueQuery);
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }

  // Until the team loads, "no team" is unknown, not true: offering Create team here would invite
  // a viewer who already has a team to create a second one.
  if (myTeamQuery.isLoading) {
    return <PendingPage spacing={8} testId="my-team-pending"><LoadingState testId="my-team-loading" /></PendingPage>;
  }
  if (myTeamQuery.isError) {
    return (
      <PendingPage spacing={8} testId="my-team-pending">
        <ErrorState
          body={extractErrorMessage(myTeamQuery.error, { fallback: teamPageFallbackError() })}
          onRetry={() => void myTeamQuery.refetch()}
          testId="my-team-error"
          title={displayString('page.teams.myTeamThisPageIs')}
        />
      </PendingPage>
    );
  }

  const isInactiveLeague = league.status !== LeagueStatus.ACTIVE;

  if (!myTeam) {
    return (
      <section className="space-y-6" data-testid="my-team-page">
        {viewer.isMember && isInactiveLeague ? (
          <Notice data-testid="my-team-league-inactive" tone="warning">
            {displayString('page.teams.myTeamThisLeagueIs')}
          </Notice>
        ) : null}
        {viewer.isMember ? (
          <CreateTeamForm isInactiveLeague={isInactiveLeague} leagueCode={leagueCode} leagueId={leagueId} />
        ) : (
          <EmptyState
            action={<LinkButton to={buildLeagueTeamsPath(leagueCode)} variant="secondary">{displayString('page.teams.myTeamSeeEveryMember')}</LinkButton>}
            body={displayString('page.teams.myTeamOnlyLeagueMembers')}
            testId="my-team-none"
            title={displayString('page.teams.myTeamYouArenT')}
          />
        )}
      </section>
    );
  }

  return (
    <section className="space-y-8" data-testid="my-team-page">
      <PageHeader
        actions={(
          <LinkButton
            data-testid="my-team-edit"
            isDisabled={isInactiveLeague}
            size="sm"
            to={buildLeagueTeamEditPath(leagueCode)}
            variant="secondary"
          >
            {displayString('page.teams.myTeamEditTeam')}
          </LinkButton>
        )}
        avatar={<TeamAvatar iconKey={myTeam.iconKey} label={displayString('page.teams.teamIcon', { team: myTeam.name })} size="md" />}
        meta={displayString('page.teams.myTeamIn', { league: league.name, owners: formatOwnerCount(myTeam) })}
        testId="my-team-identity"
        title={myTeam.name}
      />

      {isInactiveLeague ? (
        <Notice data-testid="my-team-league-inactive" tone="warning">
          {displayString('page.teams.manageTeamThisLeagueIs')}
        </Notice>
      ) : null}

      <YourEntriesSection leagueCode={leagueCode} leagueId={leagueId} />

      <PastContestsSection leagueCode={leagueCode} leagueId={leagueId} squadId={myTeam.id} />

      <SquadHistorySection leagueCode={leagueCode} leagueId={leagueId} squad={myTeam} />

      <TeamOwnersSection
        canManageAnyTeam={viewer.managesLeague}
        isBusy={owners.isPending}
        isInactiveLeague={isInactiveLeague}
        leagueCode={leagueCode}
        leagueId={leagueId}
        owners={owners}
        team={myTeam}
        testId="my-team-owners"
      />

      {viewer.isMember ? <LeaveLeagueSection league={league} /> : null}
    </section>
  );
}
