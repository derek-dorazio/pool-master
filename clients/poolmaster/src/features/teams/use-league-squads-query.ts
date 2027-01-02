import { queryOptions, useQuery } from '@tanstack/react-query';
import { getLeagueSquadQueryKey, listLeagueSquadNamesOptions, listLeagueSquadNamesQueryKey, listLeagueSquadsOptions, listLeagueSquadsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's team reads, the list, the names and every one-team read: what a write to a team in the league makes stale. */
export function teamReads(leagueId: string) {
  return [
    readsOf(listLeagueSquadsQueryKey, { path: { id: leagueId } }),
    readsOf(listLeagueSquadNamesQueryKey, { path: { id: leagueId } }),
    readsOf(getLeagueSquadQueryKey, { path: { id: leagueId } }),
  ];
}

/** Every team in a league, with its owners, as a list page takes it. Don't use for: a list to pick a team from (`useLeagueSquadNamesQuery`). */
export function leagueSquadsQueryOptions(leagueId: string) {
  return queryOptions({
    ...listLeagueSquadsOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    select: ({ squads }) => squads,
    retry: false,
  });
}

/** Every team in a league by id and name, as a read a section runs. */
export function leagueSquadNamesQueryOptions(leagueId: string) {
  return queryOptions({
    ...listLeagueSquadNamesOptions({ path: { id: leagueId } }),
    select: (answer) => answer.squads,
    retry: false,
  });
}

/** Every team in a league by id and name, for a team picker. Don't use for: owners or status (`useLeagueSquadsQuery`). */
export function useLeagueSquadNamesQuery(leagueId: string) {
  return useQuery(leagueSquadNamesQueryOptions(leagueId));
}
