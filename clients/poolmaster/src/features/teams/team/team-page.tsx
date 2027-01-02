import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import {
  buildLeagueAdminTeamPath,
  buildLeagueTeamPath,
  buildLeagueTeamsPath,
} from '@/features/leagues/league-routing';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Page,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
  actionOf,
} from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { TeamAvatar } from '../team-avatar';
import { TeamHistoryLink } from '../team-history-link';
import { commissionerChip } from '../team-owners/commissioner-chip';
import { leagueSquadQueryOptions } from '../use-league-squad-query';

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
        actions: viewer.managesLeague
          ? [actionOf.goes({ label: displayString('page.teams.teamManage'), testId: 'team-page-manage', to: buildLeagueAdminTeamPath(leagueCode, team.id) })]
          : undefined,
        avatar: <TeamAvatar iconKey={team.iconKey} label={displayString('page.teams.teamIcon', { team: team.name })} size="md" />,
        facts: [
          { kind: 'text', text: displayString('page.teams.ownerCount', { count: team.memberCount }) },
          // Said only of a team that takes no changes; an active team's status is not worth a badge.
          ...(team.changeRefusal === null ? [] : [{ kind: 'status', enumName: 'SquadStatus', value: team.status } as const]),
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
  return (
    <SectionCard testId="team-page-owners" title={displayString('page.teams.teamOwnersOwners')}>
      {team.members.length ? (
        <SectionRows>
          {team.members.map((owner) => (
            <SectionRow key={owner.userId} name={owner.user.name} nameAddon={commissionerChip(owner.leagueRole)} />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty>{displayString('page.teams.teamNoOwners', { team: team.name })}</SectionEmpty>
      )}
    </SectionCard>
  );
}
