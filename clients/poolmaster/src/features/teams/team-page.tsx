import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueRole, SquadStatus } from '@poolmaster/contract';
import { Navigate, useParams } from 'react-router';
import type { SquadDto } from '@/lib/api';
import {
  buildLeagueAdminTeamPath,
  buildLeagueTeamPath,
  buildLeagueTeamsPath,
} from '@/features/leagues/league-routing';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Chip,
  LinkButton,
  Page,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
} from '@/features/shared/ui';
import { formatOwnerCount, getActiveOwners } from './team-directory';
import { TeamAvatar } from './team-avatar';
import { TeamHistoryLink } from './team-history-link';
import { leagueSquadQueryOptions } from './use-league-squad-query';

/**
 * Another team's page: read-only for every member, with its owners and the way to its
 * trophies and history under Championships (#4122). The viewer's own team opens My team, and a commissioner manages a
 * team from Commissioner tools.
 */
export function TeamPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  const { league, viewer } = useLeagueContext(leagueCode);
  if (teamId === viewer.mySquadId) {
    return <Navigate replace to={buildLeagueTeamPath(leagueCode)} />;
  }

  return (
    <Page
      failed={displayString('page.teams.manageTeamWeCouldnT')}
      header={({ team }) => ({
        actions: viewer.managesLeague ? (
          <LinkButton data-testid="team-page-manage" size="sm" to={buildLeagueAdminTeamPath(leagueCode, team.id)} variant="secondary">
            {displayString('page.teams.teamManage')}
          </LinkButton>
        ) : undefined,
        avatar: <TeamAvatar iconKey={team.iconKey} label={displayString('page.teams.teamIcon', { team: team.name })} size="md" />,
        facts: [
          { kind: 'text', text: formatOwnerCount(team) },
          ...(team.status === SquadStatus.ACTIVE ? [] : [{ kind: 'status', enumName: 'SquadStatus', value: team.status } as const]),
        ],
        title: team.name,
      })}
      loading={displayString('page.teams.adminEditLoadingThisMember')}
      reads={{ league: leagueContextQueryOptions(leagueCode), team: leagueSquadQueryOptions(league?.id ?? '', teamId) }}
      testId="team-page"
      wayBack={{
        league: { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: '/welcome' } },
        team: {
          back: { label: displayString('page.teams.manageTeamAllMembers'), to: buildLeagueTeamsPath(leagueCode) },
          notFound: { title: displayString('page.teams.manageTeamThisMemberIsn'), body: displayString('page.teams.manageTeamTheyMayHave') },
        },
      }}
    >
      {({ team }) => (
        <>
          <TeamOwnersCard team={team} />
          <TeamHistoryLink leagueCode={leagueCode} teamId={team.id} />
        </>
      )}
    </Page>
  );
}

function TeamOwnersCard({ team }: { team: SquadDto }) {
  const owners = getActiveOwners(team);
  return (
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
  );
}
