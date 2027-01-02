import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { PlanLockedNotice } from '@/features/plans/components';
import { QueryState, Stack } from '@/features/shared/ui';
import { ChampionshipYearPage, type ChampionshipYearView } from './championship-year-page';
import { TeamHistorySection } from './team-history-section';
import { TeamYearChampionshipSection } from './team-year-championship-section';
import { TeamYearContestsSection } from './team-year-contests-section';
import { TeamYearCupsSection } from './team-year-cups-section';
import { useSquadYearHistoryQuery } from './use-championship-query';

/**
 * One team's championship year (#4122), any team of the league: its championship place, medal
 * counts and finish matrix row, its place in each cup on show, and its contests, each opening its
 * final leaderboard. A count of the matrix row (`?place=`) narrows the contests to that place.
 * A part the league lacks shows its note, as the API says of each.
 */
export function TeamYearPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  return (
    <ChampionshipYearPage testId="team-year-page" yearPath={(year) => pathTo('teamYear', { leagueCode, year, teamId })}>
      {(view) => <TeamYear {...view} teamId={teamId} />}
    </ChampionshipYearPage>
  );
}

/** The team's sections of one year, over one read of its history: they stand or fail together, under the team picker. */
function TeamYear({ teamId, ...view }: ChampionshipYearView & { teamId: string }) {
  const { league, leagueCode, viewer, year } = view;
  const historyQuery = useSquadYearHistoryQuery(league.id, teamId, year);

  return (
    <TeamHistorySection leagueCode={leagueCode} leagueId={league.id} teamId={teamId} teamName={historyQuery.data?.squadName} view="year" year={year}>
      <QueryState
        error={displayString('page.championships.yearWeCouldnT')}
        loading={displayString('page.championships.historyLoadingThisTeam')}
        query={historyQuery}
        size="tile"
        testId="team-year"
      >
        {(history) => (
          <Stack testId="team-year">
            {history.championship.lockedBy === null
              ? <TeamYearChampionshipSection {...view} championship={history.championship.place} />
              : <PlanLockedNotice league={league} feature={history.championship.lockedBy} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />}

            {history.cups.lockedBy === null
              ? <TeamYearCupsSection {...view} cups={history.cups.places} squadId={history.squadId} />
              : <PlanLockedNotice league={league} feature={history.cups.lockedBy} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />}

            <TeamYearContestsSection {...view} history={history} />
          </Stack>
        )}
      </QueryState>
    </TeamHistorySection>
  );
}
