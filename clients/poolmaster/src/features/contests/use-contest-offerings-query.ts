import { useQuery, type QueryKey } from '@tanstack/react-query';
import { getContestOfferingAtSlotQueryKey, listContestOfferingsOptions, listContestOfferingsQueryKey, listContestStartsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import type { Sport } from '@poolmaster/contract';

/** A league's offerings and its offerings on one slot (#2020, #2693): what a new or changed contest in the league makes stale. */
export function contestOfferingReads(leagueId: string): QueryKey[] {
  const path = { path: { id: leagueId } };
  return [readsOf(listContestOfferingsQueryKey, path), readsOf(getContestOfferingAtSlotQueryKey, path), ...contestStartReads(leagueId)];
}

/** Every contest's starts in the league (#3960): what a new, moved or deleted contest of the league makes stale. */
export function contestStartReads(leagueId: string): QueryKey[] {
  return [readsOf(listContestStartsQueryKey, { path: { id: leagueId } })];
}

/**
 * The league's offerings in one sport (#2020, #3953): each template with the Season slots a contest
 * of it would cover, its label, suggested name, dates, teams and whether it opens now, and each of
 * their events' next slot. The API works them out; Create contest offers them as they come. Read
 * once both the league and the sport are known.
 */
export function useContestOfferingsQuery(leagueId: string | undefined, sport: Sport | undefined) {
  return useQuery({
    ...readWhenKnown(listContestOfferingsOptions, leagueId === undefined || sport === undefined ? null : { path: { id: leagueId }, query: { sport } }),
    retry: false,
  });
}
