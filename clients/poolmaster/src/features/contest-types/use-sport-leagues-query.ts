import { useQuery } from '@tanstack/react-query';
import { listSportLeaguesOptions, listSportLeaguesQueryKey } from '@/lib/api';

/** The list of every sport league: what a write to any sport league makes stale. It is asked with nothing, so its key is its one read. */
export function sportLeagueListReads() {
  return [listSportLeaguesQueryKey()];
}

/**
 * Every sport league, of every sport: how the contest types pages name the NFL or the PGA TOUR.
 * Anyone may read them, signed in or not, as the contest templates. One read with the hook below.
 */
export function useSportLeaguesQuery() {
  return useQuery({
    ...listSportLeaguesOptions(),
    select: (answer) => answer.sportLeagues,
    retry: false,
  });
}
