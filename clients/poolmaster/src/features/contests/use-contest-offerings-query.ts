import { useQuery, type QueryKey } from '@tanstack/react-query';
import { getContestOfferingAtSlotQueryKey, listContestEventsQueryKey, listContestOfferingsOptions, listContestOfferingsQueryKey, listContestStartsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import { timedRead } from '@/lib/timed-read';

/**
 * A league's offerings, its offerings on one slot (#2020, #2693) and its event lists, which mark
 * what it already runs (#3960): what a new or changed contest in the league makes stale.
 */
export function contestOfferingReads(leagueId: string): QueryKey[] {
  const path = { path: { id: leagueId } };
  return [readsOf(listContestOfferingsQueryKey, path), readsOf(getContestOfferingAtSlotQueryKey, path), readsOf(listContestEventsQueryKey, path), ...contestStartReads(leagueId)];
}

/** Every contest's starts in the league (#3960): what a new, moved or deleted contest of the league makes stale. */
export function contestStartReads(leagueId: string): QueryKey[] {
  return [readsOf(listContestStartsQueryKey, { path: { id: leagueId } })];
}

/**
 * The league's offerings on one event (#2020, #3960): each template with the Season slots a contest
 * of it would cover, its label, suggested name, dates, how many it covers, whether it opens now and why not, and
 * the event's next slot. The API works them out; Set up offers them as they come. Read once both
 * the league and the event are known, and again when the API says to, as an offering closes.
 */
export function useContestOfferingsQuery(leagueId: string | undefined, sportEventId: string | undefined) {
  return useQuery(timedRead(readWhenKnown(listContestOfferingsOptions, leagueId === undefined || sportEventId === undefined ? null : { path: { id: leagueId }, query: { sportEventId } })));
}
