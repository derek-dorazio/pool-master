import { useMemo } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { listLeaguesOptions, listLeaguesQueryKey } from '@/lib/api';

/** The viewer's leagues list: what joining, leaving, creating, renaming or deleting a league makes stale. */
export function leagueListReads() {
  return [listLeaguesQueryKey()];
}

/**
 * The viewer's leagues once a write took one away (they left it, or deleted it): the list read
 * again, joining the re-read the write already started. A page that sends them on from here waits
 * for it, because the list still in the cache offers the league that is gone. Undefined when it
 * could not be read, which the welcome page then says, with Try again.
 */
export async function leagueListAfterLeagueGone(queryClient: QueryClient) {
  try {
    return await queryClient.query(listLeaguesOptions());
  } catch {
    return undefined;
  }
}

/**
 * #202 (A8) — the leagues list, with the viewer's memberships alongside it.
 *
 * This is the one read where viewer context is a set rather than a single edge: the caller is
 * looking at many leagues at once, so `LeagueListResponse` carries their memberships once as an
 * array instead of repeating a relationship block on every league. `commissionerLeagueIds` is
 * the API's answer to the question callers ask of it (#2962): the leagues where the viewer holds
 * an active commissioner membership.
 */
export function useLeaguesQuery({ enabled = true }: { enabled?: boolean } = {}) {
  const query = useQuery({
    ...listLeaguesOptions(),
    enabled,
    retry: false,
  });

  // The API answers which leagues the viewer is a commissioner of (#2962), and which each screen
  // lists (#3169): the web looks the leagues up by those ids and filters nothing.
  const { data } = query;
  const ids = data?.commissionerLeagueIds;
  const commissionerLeagueIds = useMemo<ReadonlySet<string>>(() => new Set(ids ?? []), [ids]);
  const lists = useMemo(() => {
    if (!data) return null;
    const byId = new Map(data.leagues.map((league) => [league.id, league]));
    const pick = (leagueIds: readonly string[]) => leagueIds.flatMap((id) => {
      const league = byId.get(id);
      return league ? [league] : [];
    });
    return {
      offeredLeagues: pick(data.offeredLeagueIds),
      commissionedLeagues: pick(data.commissionerLeagueIds),
      runningLeagues: pick(data.runningLeagueIds),
    };
  }, [data]);

  return {
    query,
    leagues: data?.leagues,
    commissionerLeagueIds,
    /** The leagues the selector and the leagues page offer, as the API lists them. */
    offeredLeagues: lists?.offeredLeagues,
    /** The leagues the viewer runs, of any status. */
    commissionedLeagues: lists?.commissionedLeagues,
    /** The active leagues the viewer runs. */
    runningLeagues: lists?.runningLeagues,
    runsOnlyInactiveLeagues: data?.runsOnlyInactiveLeagues ?? false,
  };
}
