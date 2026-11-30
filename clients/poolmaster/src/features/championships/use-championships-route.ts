import { useParams } from 'react-router';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { isChampionshipYearClosed, parseChampionshipYearParam } from './championship-year';
import { useChampionshipCalendarQuery } from './use-championship-query';

/**
 * What every Championships page reads from its route: the league, the viewer, the year and the
 * league's championship calendar (#2021), with whether it has closed the year. `ChampionshipsLayout`
 * has already loaded the league and the calendar and checked the year before a page renders.
 */
export function useChampionshipsRoute() {
  const { leagueCode = '', year: yearParam } = useParams<{ leagueCode: string; year: string }>();
  const { league, viewer } = useLeagueContext(leagueCode);
  const calendar = useChampionshipCalendarQuery(league?.id ?? '').data;
  const year = parseChampionshipYearParam(yearParam) ?? 0;
  return {
    calendar,
    isYearClosed: isChampionshipYearClosed(calendar, year),
    league,
    leagueCode,
    leagueId: league?.id ?? '',
    viewer,
    year,
  };
}
