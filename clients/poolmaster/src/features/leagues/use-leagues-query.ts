import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listLeagues } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';
import { throwApiError } from '@/lib/errors';
import type { LeagueListCache } from './league-cache';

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
    queryKey: QueryKeys.leagues.list,
    queryFn: async (): Promise<LeagueListCache> => {
      const response = await listLeagues();
      if (!response.data) {
        throwApiError(response.error, 'League list response is missing data.');
      }

      return {
        leagues: response.data.leagues,
        memberships: response.data.memberships,
        commissionerLeagueIds: response.data.commissionerLeagueIds,
      };
    },
    enabled,
    retry: false,
  });

  // The API answers which leagues the viewer is a commissioner of (#2962).
  const ids = query.data?.commissionerLeagueIds;
  const commissionerLeagueIds = useMemo<ReadonlySet<string>>(() => new Set(ids ?? []), [ids]);

  return {
    query,
    leagues: query.data?.leagues,
    commissionerLeagueIds,
  };
}
