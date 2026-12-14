import { useQuery } from '@tanstack/react-query';
import { getCupProjectionOptions, getCupProjectionQueryKey, getCupSquadPointsOptions, getCupSquadPointsQueryKey, listCupsOptions, listCupsQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { CONTEST_POLL_INTERVAL_MS } from '@/features/contests/contest-status';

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
export function useSeasonCupsQuery(leagueId: string, championshipYear: number) {
  return useQuery({
    ...listCupsOptions({ path: { id: leagueId }, query: { championshipYear } }),
    select: (answer) => answer.cups,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * An open cup's standings if its live contests ended now: read only while one is live, and
 * refreshed as often as a live leaderboard until a read fails.
 */
export function useCupProjectionQuery(leagueId: string, cupId: string, isLive: boolean) {
  return useQuery({
    ...getCupProjectionOptions({ path: { id: leagueId, cupId } }),
    select: (answer) => answer.projection,
    enabled: Boolean(leagueId && cupId) && isLive,
    // A projection that failed stays failed until the page is opened again, rather than asking every 30s.
    refetchInterval: (query) => (isLive && query.state.status !== 'error' ? CONTEST_POLL_INTERVAL_MS : false),
    retry: false,
  });
}

/** One squad's points in one of the league's cups, counted contest by counted contest, with the cup's name. */
export function useCupSquadPointsQuery(leagueId: string, cupId: string, squadId: string) {
  return useQuery({
    ...getCupSquadPointsOptions({ path: { id: leagueId, cupId, squadId } }),
    select: (answer) => answer.squadPoints,
    enabled: Boolean(leagueId && cupId && squadId),
    retry: false,
  });
}
