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
 * picker offers, the Season tab lists and an event's edition is named by. An empty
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

/** The Seasons of a sport league with slots that need dates, from the same read as its Seasons: what the League page warns about. */
export function useSeasonsNeedingDatesQuery(sportLeagueId: string) {
  return useQuery({
    ...sportLeagueSeasonsQueryOptions(sportLeagueId),
    select: (answer: SportLeagueSeasonListResponse) => answer.seasonsNeedingDates,
  });
}
