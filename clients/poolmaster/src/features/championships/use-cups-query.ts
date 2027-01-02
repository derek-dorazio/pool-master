import { queryOptions, useQuery } from '@tanstack/react-query';
import { getCupProjectionOptions, getCupProjectionQueryKey, getCupSquadPointsOptions, getCupSquadPointsQueryKey, listCupsOptions, listCupsQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** Every cup read of one league: each season's cups, their projections and each squad's points. */
export function cupReads(leagueId: string) {
  const ofLeague = { path: { id: leagueId } };
  return [
    readsOf(listCupsQueryKey, ofLeague),
    readsOf(getCupProjectionQueryKey, ofLeague),
    readsOf(getCupSquadPointsQueryKey, ofLeague),
  ];
}

/** A league's sports league cups of one season, each with its standings and contests (#841). */
export function seasonCupsQueryOptions(leagueId: string, championshipYear: number) {
  return queryOptions({
    ...listCupsOptions({ path: { id: leagueId }, query: { championshipYear } }),
    select: (answer) => answer.cups,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The read above, for a screen that draws its own states. */
export function useSeasonCupsQuery(leagueId: string, championshipYear: number) {
  return useQuery(seasonCupsQueryOptions(leagueId, championshipYear));
}

/**
 * An open cup's standings if its live contests ended now: read only while the viewer asks for it,
 * again each time they ask, and dropped with the page or on another cup.
 * Don't use for: a cup's standings (`useSeasonCupsQuery`).
 */
export function useCupProjectionQuery(leagueId: string, cupId: string, isAsked: boolean) {
  return useQuery({
    ...getCupProjectionOptions({ path: { id: leagueId, cupId } }),
    select: (answer) => answer.projection,
    enabled: isAsked,
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** One squad's points in one of the league's cups, counted contest by counted contest, with the cup's name. */
export function cupSquadPointsQueryOptions(leagueId: string, cupId: string, squadId: string) {
  return queryOptions({
    ...getCupSquadPointsOptions({ path: { id: leagueId, cupId, squadId } }),
    select: (answer) => answer.squadPoints,
    enabled: Boolean(leagueId && cupId && squadId),
    retry: false,
  });
}
