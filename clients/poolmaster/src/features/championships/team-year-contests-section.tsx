import { displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import type { ContestResultSummaryDto, SquadYearHistoryDto } from '@/lib/api';
import { Button, ErrorState, LoadingState, SectionCard } from '@/features/shared/ui';
import { ChampionshipContestList } from './championship-contest-list';
import { describeContestResultFilter } from './championship-view';
import { useChampionshipsRoute } from './use-championships-route';
import { squadCountedContestsQueryOptions } from './use-championship-query';

/** A team's contests of one year (#4122), all of them from the page's own read, or the ones it finished in the place picked. */
export function TeamYearContestsSection({ history, onPlace, place }: { history: SquadYearHistoryDto; onPlace: (place: number | null) => void; place: number | null }) {
  const { leagueId, year } = useChampionshipsRoute();
  const { contests } = history;
  return (
    <SectionCard
      headingLevel={3}
      title={describeContestResultFilter({ squadName: history.squadName, place }, year)}
      titleTestId="team-year-contests-heading"
      trailing={place === null ? null : (
        <Button data-testid="team-year-contests-clear" onClick={() => onPlace(null)} size="sm" type="button" variant="subtle">
          {displayString('page.championships.yearShowEveryContest')}
        </Button>
      )}
    >
      {place === null
        ? <TeamYearContests areCounted={contests.areCounted} contests={contests.results} history={history} />
        : <TeamYearPlaceContests history={history} leagueId={leagueId} place={place} />}
    </SectionCard>
  );
}

/** The contests the team finished in one place: one cell of its finish matrix row, read when it is picked. */
function TeamYearPlaceContests({ history, leagueId, place }: { history: SquadYearHistoryDto; leagueId: string; place: number }) {
  const contestsQuery = useQuery(squadCountedContestsQueryOptions(leagueId, history.year, { place, squadId: history.squadId }));
  if (contestsQuery.isError) {
    return <ErrorState body={displayString('page.championships.yearWeCouldnT2')} onRetry={() => void contestsQuery.refetch()} size="inline" testId="team-year-contests-error" />;
  }
  return contestsQuery.data
    ? <TeamYearContests areCounted contests={contestsQuery.data} history={history} />
    : <LoadingState body={displayString('page.championships.yearLoadingThisTeam')} rows={3} size="inline" />;
}

function TeamYearContests({ areCounted, contests, history }: { areCounted: boolean; contests: ContestResultSummaryDto[]; history: SquadYearHistoryDto }) {
  const { leagueCode } = useChampionshipsRoute();
  return (
    <ChampionshipContestList
      contests={contests}
      emptyBody={describeNoContests(areCounted, history)}
      isInChampionship={areCounted}
      leagueCode={leagueCode}
      testIdPrefix="team-year-contest"
    />
  );
}

/** Why the list is empty: nothing counted for the team, or, where the league has no championship, no contest finished. */
function describeNoContests(areCounted: boolean, { isOver, squadName: team, year }: SquadYearHistoryDto): string {
  if (!areCounted) return displayString('page.championships.yearNoContests', { team, year });
  return isOver ? displayString('page.championships.yearNotPlaced', { team, year }) : displayString('page.championships.yearNotPlacedYet', { team, year });
}
