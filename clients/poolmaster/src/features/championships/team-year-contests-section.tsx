import { displayString } from '@poolmaster/contract/display-strings';
import { useSearchParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { ContestResultSummaryDto, SquadYearHistoryDto } from '@/lib/api';
import { actionOf, SectionCard } from '@/features/shared/ui';
import { ChampionshipContestList } from './championship-contest-list';
import { describeContestResultFilter } from './championship-view';
import type { ChampionshipYearView } from './championship-year-page';
import { parseTeamPlace } from './squad-year-view';
import { squadCountedContestsQueryOptions } from './use-championship-query';

/** A team's contests of one year (#4122): all of them, from the page's own read, or the ones it finished in the place the address names, read then. */
export function TeamYearContestsSection({ history, league, leagueCode, year }: ChampionshipYearView & { history: SquadYearHistoryDto }) {
  const [searchParams] = useSearchParams();
  const place = parseTeamPlace(searchParams, history.championship.place);
  const title = describeContestResultFilter({ squadName: history.squadName, place }, year);
  const list = (contests: ContestResultSummaryDto[], areCounted: boolean) => (
    <ChampionshipContestList
      contests={contests}
      emptyBody={describeNoContests(areCounted, history)}
      isInChampionship={areCounted}
      leagueCode={leagueCode}
      testIdPrefix="team-year-contest"
    />
  );

  if (place === null) {
    return (
      <SectionCard headingLevel={3} title={title} titleTestId="team-year-contests-heading">
        {list(history.contests.results, history.contests.areCounted)}
      </SectionCard>
    );
  }
  return (
    <SectionCard
      failed={displayString('page.championships.yearWeCouldnT2')}
      headingLevel={3}
      loading={displayString('page.championships.yearLoadingThisTeam')}
      reads={squadCountedContestsQueryOptions(league.id, year, { place, squadId: history.squadId })}
      testId="team-year-contests-section"
      title={title}
      titleTestId="team-year-contests-heading"
      trailing={[actionOf.goes({
        label: displayString('page.championships.yearShowEveryContest'),
        testId: 'team-year-contests-clear',
        to: pathTo('teamYear', { leagueCode, year, teamId: history.squadId }),
      })]}
    >
      {(contests) => list(contests, true)}
    </SectionCard>
  );
}

/** Why the list is empty: nothing counted for the team, or, where the league has no championship, no contest finished. */
function describeNoContests(areCounted: boolean, { isOver, squadName: team, year }: SquadYearHistoryDto): string {
  if (!areCounted) return displayString('page.championships.yearNoContests', { team, year });
  return isOver ? displayString('page.championships.yearNotPlaced', { team, year }) : displayString('page.championships.yearNotPlacedYet', { team, year });
}
