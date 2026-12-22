import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueRole, SquadStatus } from '@poolmaster/contract';
import { Navigate, useParams } from 'react-router';
import { SquadHistorySection } from '@/features/championships/squad-history-section';
import {
  buildLeagueAdminTeamPath,
  buildLeagueTeamPath,
  buildLeagueTeamsPath,
} from '@/features/leagues/league-routing';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Chip,
  PageHeader,
  LinkButton,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
} from '@/features/shared/ui';
import { formatOwnerCount, getActiveOwners } from './team-directory';
import { TeamAvatar } from './team-avatar';
import { teamLoadState } from './team-load-state';
import { useLeagueSquadQuery } from './use-league-squad-query';

/**
 * Another team's page: read-only for every member, with its owners and its year in the
 * championship and cups (#872). The viewer's own team opens My team, and a commissioner manages a
 * team from Commissioner tools.
 */
export function TeamPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  const { query: leagueQuery, league, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const teamQuery = useLeagueSquadQuery(leagueId, teamId);

  const leagueContext = useLeagueContextGuard(leagueQuery, { loadingBody: displayString('page.teams.adminEditLoadingThisMember') });
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }
  if (teamId === viewer.mySquadId) {
    return <Navigate replace to={buildLeagueTeamPath(leagueCode)} />;
  }
  const team = teamQuery.data;
  const loadState = teamLoadState({ allMembersPath: buildLeagueTeamsPath(leagueCode), query: teamQuery, testId: 'team-page' });
  if (loadState || !team) {
    return loadState;
  }

  const owners = getActiveOwners(team);

  return (
    <section className="space-y-8" data-testid="team-page">
      <PageHeader
        actions={viewer.managesLeague ? (
          <LinkButton
            data-testid="team-page-manage"
            size="sm"
            to={buildLeagueAdminTeamPath(leagueCode, team.id)}
            variant="secondary"
          >
            {displayString('page.teams.teamManage')}
          </LinkButton>
        ) : undefined}
        avatar={<TeamAvatar iconKey={team.iconKey} label={displayString('page.teams.teamIcon', { team: team.name })} size="md" />}
        meta={`${formatOwnerCount(team)}${team.status === SquadStatus.ACTIVE ? '' : displayString('page.teams.teamInactive')}`}
        testId="team-page-identity"
        title={team.name}
      />

      <SectionCard testId="team-page-owners" title={displayString('page.teams.teamOwnersOwners')}>
        {owners.length ? (
          <SectionRows>
            {owners.map((owner) => (
              <SectionRow
                aside={owner.leagueRole === LeagueRole.COMMISSIONER ? <Chip>{displayString('page.teams.manageTeamsCommissioner')}</Chip> : null}
                key={owner.userId}
                name={owner.user.name}
              />
            ))}
          </SectionRows>
        ) : (
          <SectionEmpty>{displayString('page.teams.teamNoOwners', { team: team.name })}</SectionEmpty>
        )}
      </SectionCard>

      <SquadHistorySection leagueCode={leagueCode} leagueId={leagueId} squad={team} />
    </section>
  );
}
