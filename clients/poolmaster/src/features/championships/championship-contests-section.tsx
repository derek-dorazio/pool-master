import { displayString } from '@poolmaster/contract/display-strings';
import { useSearchParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { ChampionshipDto } from '@/lib/api';
import { actionOf, SectionCard } from '@/features/shared/ui';
import { ChampionshipContestList } from './championship-contest-list';
import { describeContestResultFilter, parseContestResultFilter } from './championship-view';
import type { ChampionshipYearView } from './championship-year-page';
import { squadCountedContestsQueryOptions, yearContestsQueryOptions } from './use-championship-query';

/** The year's final contests, or only those behind the finish count the address names, which the title then says in words. */
export function ChampionshipContestsSection({ championship, league, leagueCode, year }: ChampionshipYearView & { championship: ChampionshipDto }) {
  const [searchParams] = useSearchParams();
  const filter = parseContestResultFilter(searchParams, championship.standings, championship.matrixPlaces);
  return (
    <SectionCard
      failed={displayString('page.championships.championshipWeCouldnT2')}
      help={filter ? undefined : displayString('page.championships.championshipTapACount')}
      loading={displayString('page.championships.championshipLoadingTheYear')}
      reads={filter ? squadCountedContestsQueryOptions(league.id, year, filter) : yearContestsQueryOptions(league.id, year)}
      testId="championship-contests-section"
      title={describeContestResultFilter(filter, year)}
      titleTestId="championship-contests-heading"
      trailing={filter ? [actionOf.goes({
        label: displayString('page.championships.yearShowEveryContest'),
        testId: 'championship-contests-clear',
        to: pathTo('championship', { leagueCode, year }),
      })] : undefined}
    >
      {(contests) => (
        <ChampionshipContestList
          contests={contests}
          emptyBody={displayString('page.championships.championshipNoneFinal', { year })}
          leagueCode={leagueCode}
        />
      )}
    </SectionCard>
  );
}
