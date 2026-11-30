import { useQueries } from '@tanstack/react-query';
import { championshipContestsQueryOptions, useChampionshipCalendarQuery } from '@/features/championships/use-championship-query';
import { pickRecentlyFinal, recentlyFinalSince, recentlyFinalYears } from './recently-final';

/**
 * The league's contests that went final in the last few days (#1763), each with the viewer's
 * team's finish, for League Home's More contests: the championship year's results read My team's
 * Past contests uses, narrowed on the server to the last few days (#1782), for every open year and
 * the newest closed one (#2021).
 */
export function useRecentlyFinalContests(leagueId: string, mySquadId: string | null, now: Date) {
  const calendar = useChampionshipCalendarQuery(leagueId).data;
  const since = recentlyFinalSince(now);
  const yearQueries = useQueries({
    queries: recentlyFinalYears(calendar).map((year) => championshipContestsQueryOptions(leagueId, year, null, mySquadId, since)),
  });
  return pickRecentlyFinal(yearQueries.flatMap((query) => query.data ?? []), now);
}
