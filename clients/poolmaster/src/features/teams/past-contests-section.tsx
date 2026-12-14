import { displayString } from '@poolmaster/shared/display-strings';
import { useSearchParams } from 'react-router';
import { ChampionshipContestList } from '@/features/championships/championship-contest-list';
import { SquadFinishShown } from '@/features/championships/championship-view';
import { useChampionshipContestsQuery, useSquadLatestContestsQuery } from '@/features/championships/use-championship-query';
import { chooseContestHistoryYear } from '@/features/contests/contest-history';
import { useContestFinishedYearsQuery } from '@/features/contests/use-league-contests-query';
import { PAST_CONTESTS_PARAMS, buildLeagueTeamPastContestsPath } from '@/features/leagues/league-routing';
import { ErrorState, LoadingState, SectionCard, SectionEmpty, YearPicker } from '@/features/shared/ui';

/**
 * My team's Past contests (#1763), moved from Contests › Past: the contests the viewer's team
 * entered, newest first, each with its place where it placed (a squares contest has none), opening
 * the contest page. The latest few show, as the API picks them (#3135);
 * All (`?past=all`) opens the whole list here, a year at a time (`?pastYear=`, the newest by
 * default). `?focus=` tints and scrolls to the contest a final contest's breadcrumb came from.
 */
export function PastContestsSection({
  leagueCode,
  leagueId,
  squadId,
}: {
  leagueCode: string;
  leagueId: string;
  squadId: string;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const showAll = searchParams.get(PAST_CONTESTS_PARAMS.all) === 'all';
  const yearsQuery = useContestFinishedYearsQuery(leagueId);
  const years = yearsQuery.data ?? [];
  const year = chooseContestHistoryYear(years, showAll ? searchParams.get(PAST_CONTESTS_PARAMS.year) : null);
  // The latest few and whether All shows more are the API's (#3135); All lists a year at a time,
  // only the contests the team entered, each with its finish (#1570, #1763).
  const latestQuery = useSquadLatestContestsQuery(leagueId, squadId, !showAll);
  const yearQuery = useChampionshipContestsQuery(leagueId, showAll ? year : null, null, squadId);
  const resultsQuery = showAll ? yearQuery : latestQuery;
  const shown = showAll ? yearQuery.data : latestQuery.data?.contests;
  const hasMore = latestQuery.data?.hasMore ?? false;
  const chooseYear = (next: number) => setSearchParams((current) => {
    const params = new URLSearchParams(current);
    params.set(PAST_CONTESTS_PARAMS.year, String(next));
    params.delete(PAST_CONTESTS_PARAMS.focus);
    return params;
  }, { replace: true });

  return (
    <SectionCard
      footer={showAll || !hasMore ? undefined : { label: displayString('page.teams.pastContestsAll'), testId: 'my-team-past-contests-all', to: buildLeagueTeamPastContestsPath(leagueCode) }}
      testId="my-team-past-contests"
      title={displayString('page.teams.pastContestsPastContests')}
      trailing={showAll && year !== null && years.length > 1 ? (
        <YearPicker onChange={chooseYear} testId="my-team-past-contests-year" value={year} years={years} />
      ) : null}
    >
      {yearsQuery.isError ? (
        <ErrorState body={displayString('page.teams.pastContestsWeCouldnT')} onRetry={() => void yearsQuery.refetch()} size="inline" testId="my-team-past-contests-error" />
      ) : yearsQuery.isLoading ? (
        <LoadingState body={displayString('page.teams.pastContestsLoadingYourPast')} rows={3} size="inline" />
      ) : year === null ? (
        <SectionEmpty testId="my-team-past-contests-none">{displayString('page.teams.pastContestsNoFinishedContests')}</SectionEmpty>
      ) : resultsQuery.isError ? (
        <ErrorState body={showAll ? displayString('page.teams.pastLoadYearFailed', { year }) : displayString('page.teams.pastContestsWeCouldnT')} onRetry={() => void resultsQuery.refetch()} size="inline" testId="my-team-past-contests-error" />
      ) : shown === undefined ? (
        <LoadingState body={displayString('page.teams.pastContestsLoadingYourPast')} rows={3} size="inline" />
      ) : (
        <ChampionshipContestList
          contests={shown}
          emptyBody={displayString('page.teams.pastNoneInYear', { year })}
          finishShown={SquadFinishShown.PLACE}
          focusContestId={searchParams.get(PAST_CONTESTS_PARAMS.focus)}
          leagueCode={leagueCode}
          testIdPrefix="my-team-past-contest"
        />
      )}
    </SectionCard>
  );
}
