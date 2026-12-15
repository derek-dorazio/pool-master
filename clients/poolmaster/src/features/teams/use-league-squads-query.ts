import { useQuery } from '@tanstack/react-query';
import { getLeagueSquadQueryKey, listLeagueSquadsOptions, listLeagueSquadsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's team reads, the list and every one-team read: what a write to a team in the league makes stale. */
export function teamReads(leagueId: string) {
  return [
    readsOf(listLeagueSquadsQueryKey, { path: { id: leagueId } }),
    readsOf(getLeagueSquadQueryKey, { path: { id: leagueId } }),
  ];
}

/** Every team in a league, with its owners. One query and one cache entry for every page. */
export function useLeagueSquadsQuery(leagueId: string) {
  return useQuery({
    ...readWhenKnown(listLeagueSquadsOptions, leagueId ? { path: { id: leagueId } } : null),
    select: (answer) => answer.squads,
    retry: false,
  });
}
