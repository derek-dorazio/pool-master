import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { SectionCard } from '@/features/shared/ui';
import { leagueSquadNamesQueryOptions } from '@/features/teams/use-league-squads-query';
import { ChampionshipYearPage, type ChampionshipYearView } from './championship-year-page';

/**
 * The Teams tab with no team named opens the viewer's own (#4122). A viewer with no team, such as a
 * root admin, opens the first one the league lists.
 */
export function TeamYearRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <ChampionshipYearPage testId="team-year-redirect-page" yearPath={(year) => pathTo('championshipTeams', { leagueCode, year })}>
      {(view) => <FirstTeam {...view} />}
    </ChampionshipYearPage>
  );
}

function FirstTeam({ league, leagueCode, viewer, year }: ChampionshipYearView) {
  const open = (teamId: string) => <Navigate replace to={pathTo('teamYear', { leagueCode, year, teamId })} />;
  if (viewer.mySquadId !== null) return open(viewer.mySquadId);
  return (
    <SectionCard
      empty={{ when: (squads) => squads.length === 0, words: displayString('page.championships.teamHistoryNoTeams') }}
      failed={displayString('page.championships.teamHistoryTeamsFailed')}
      loading={displayString('page.championships.teamHistoryLoading')}
      reads={leagueSquadNamesQueryOptions(league.id)}
      testId="team-history-teams"
      title={displayString('page.championships.teamHistoryTab')}
    >
      {(squads) => squads.slice(0, 1).map((team) => <Navigate key={team.id} replace to={pathTo('teamYear', { leagueCode, year, teamId: team.id })} />)}
    </SectionCard>
  );
}
