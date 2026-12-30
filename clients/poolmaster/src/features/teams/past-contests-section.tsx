import { displayString } from '@poolmaster/contract/display-strings';
import { useSearchParams } from 'react-router';
import type { ContestResultSummaryDto } from '@/lib/api';
import { ChampionshipContestList } from '@/features/championships/championship-contest-list';
import { squadLatestContestsQueryOptions, useSquadEnteredContestsQuery } from '@/features/championships/use-championship-query';
import { chooseContestHistoryYear } from '@/features/contests/contest-history';
import { contestFinishedYearsQueryOptions } from '@/features/contests/use-league-contests-query';
import { PAST_CONTESTS_PARAMS, buildLeagueTeamPastContestsPath } from '@/features/leagues/league-routing';
import { QueryState, SectionCard } from '@/features/shared/ui';

type PastContestsProps = { leagueCode: string; leagueId: string; squadId: string };

const SECTION_TEST_ID = 'my-team-past-contests';

/**
 * My team's Past contests (#1763), moved from Contests › Past: the contests the viewer's team
 * entered, newest first, each with its place where it placed (a squares contest has none), opening
 * the contest page. The latest few show, as the API picks them (#3135);
 * All (`?past=all`) opens the whole list here, a year at a time (`?pastYear=`, the newest by
 * default). `?focus=` tints and scrolls to the contest a final contest's breadcrumb came from.
 */
export function PastContestsSection(props: PastContestsProps) {
  const [searchParams] = useSearchParams();
  return searchParams.get(PAST_CONTESTS_PARAMS.all) === 'all' ? <AllPastContests {...props} /> : <LatestPastContests {...props} />;
}

/** The words both views share: what loads, what did not, and that the league has finished none. */
function pastContestsWords() {
  return {
    failed: displayString('page.teams.pastContestsWeCouldnT'),
    loading: displayString('page.teams.pastContestsLoadingYourPast'),
    noneFinished: displayString('page.teams.pastContestsNoFinishedContests'),
    title: displayString('page.teams.pastContestsPastContests'),
  };
}

/** The latest few and whether All shows more, both the API's answer (#3135). */
function LatestPastContests({ leagueCode, leagueId, squadId }: PastContestsProps) {
  const { failed, loading, noneFinished, title } = pastContestsWords();
  return (
    <SectionCard
      empty={{ when: ({ years }) => years.length === 0, words: noneFinished }}
      failed={failed}
      footer={({ latest }) => (latest.hasMore
        ? { label: displayString('page.teams.pastContestsAll'), testId: 'my-team-past-contests-all', to: buildLeagueTeamPastContestsPath(leagueCode) }
        : undefined)}
      loading={loading}
      reads={{ years: contestFinishedYearsQueryOptions(leagueId), latest: squadLatestContestsQueryOptions(leagueId, squadId) }}
      testId={SECTION_TEST_ID}
      title={title}
    >
      {({ latest, years }) => {
        const newest = chooseContestHistoryYear(years, null);
        return newest === null ? null : <PastContestRows contests={latest.contests} leagueCode={leagueCode} year={newest} />;
      }}
    </SectionCard>
  );
}

/** Every contest the team entered, a year at a time, only the years the league finished contests in (#1570, #1763). */
function AllPastContests({ leagueCode, leagueId, squadId }: PastContestsProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { failed, loading, noneFinished, title } = pastContestsWords();
  const yearOf = (years: readonly number[]) => chooseContestHistoryYear(years, searchParams.get(PAST_CONTESTS_PARAMS.year));
  const chooseYear = (next: string) => setSearchParams((current) => {
    const params = new URLSearchParams(current);
    params.set(PAST_CONTESTS_PARAMS.year, next);
    params.delete(PAST_CONTESTS_PARAMS.focus);
    return params;
  }, { replace: true });

  return (
    <SectionCard
      empty={{ when: (years) => years.length === 0, words: noneFinished }}
      failed={failed}
      loading={loading}
      reads={contestFinishedYearsQueryOptions(leagueId)}
      testId={SECTION_TEST_ID}
      title={title}
      trailing={(years) => {
        const year = yearOf(years);
        if (year === null || years.length < 2) return undefined;
        return {
          label: displayString('page.shared.yearPickerSeason'),
          onChange: chooseYear,
          options: years.map((each) => ({ label: String(each), value: String(each) })),
          testId: 'my-team-past-contests-year',
          value: String(year),
        };
      }}
    >
      {(years) => {
        const year = yearOf(years);
        return year === null ? null : <YearPastContests leagueCode={leagueCode} leagueId={leagueId} squadId={squadId} year={year} />;
      }}
    </SectionCard>
  );
}

/** One year's contests. Its read needs the year, which the section's own read answers, so it waits by itself. */
function YearPastContests({ leagueCode, leagueId, squadId, year }: PastContestsProps & { year: number }) {
  const yearQuery = useSquadEnteredContestsQuery(leagueId, squadId, year);
  return (
    <QueryState
      error={displayString('page.teams.pastLoadYearFailed', { year })}
      loading={displayString('page.teams.pastContestsLoadingYourPast')}
      query={yearQuery}
      rows={3}
      testId={SECTION_TEST_ID}
    >
      {(contests) => <PastContestRows contests={contests} leagueCode={leagueCode} year={year} />}
    </QueryState>
  );
}

function PastContestRows({ contests, leagueCode, year }: { contests: ContestResultSummaryDto[]; leagueCode: string; year: number }) {
  const [searchParams] = useSearchParams();
  return (
    <ChampionshipContestList
      contests={contests}
      emptyBody={displayString('page.teams.pastNoneInYear', { year })}
      focusContestId={searchParams.get(PAST_CONTESTS_PARAMS.focus)}
      leagueCode={leagueCode}
      testIdPrefix="my-team-past-contest"
      withPoints={false}
    />
  );
}
