import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  getNextSportLeagueSeasonProposalQueryKey,
  listSportLeagueSeasonsOptions,
  listSportLeagueSeasonsQueryKey,
  type SportLeagueSeasonListResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/**
 * What a write to a sport league's Seasons or slots makes stale: its Seasons, and the next Season
 * the API proposes from them. With no `sportLeagueId`, every sport league's.
 */
export function seasonReads(sportLeagueId?: string): QueryKey[] {
  const asked = sportLeagueId === undefined ? {} : { path: { sportLeagueId } };
  return [readsOf(listSportLeagueSeasonsQueryKey, asked), readsOf(getNextSportLeagueSeasonProposalQueryKey, asked)];
}

/**
 * A sport league's Seasons (#2003), latest first, each labelled by its name: what every Season
 * picker offers, the Structure tab lists and an event's edition is named by. An empty
 * `sportLeagueId` reads nothing. Seasons are added by migration, so the read stays fresh a while.
 */
export function sportLeagueSeasonsQueryOptions(sportLeagueId: string) {
  return {
    ...readWhenKnown(listSportLeagueSeasonsOptions, sportLeagueId === '' ? null : { path: { sportLeagueId } }),
    select: (answer: SportLeagueSeasonListResponse) => answer.seasons,
    retry: false,
    staleTime: 5 * 60_000,
  };
}

export function useSportLeagueSeasonsQuery(sportLeagueId: string) {
  return useQuery(sportLeagueSeasonsQueryOptions(sportLeagueId));
}

/**
 * The Season a picker opens on: the one chosen, else the league's current Season, which the API
 * names. Null only for a league no migration has given a Season.
 */
export function seasonIdOrCurrent(
  chosen: string | null,
  sportLeague: { currentSeasonId: string | null } | undefined,
): string | null {
  return chosen ?? sportLeague?.currentSeasonId ?? null;
}
