import { useQuery, type QueryKey } from '@tanstack/react-query';
import { getChosenGameChoicesQueryKey, getContestOfferingAtSlotQueryKey, getCreateContestSetUpOptions, getCreateContestSetUpQueryKey, listContestEventsQueryKey, listContestStartsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import { timedRead } from '@/lib/timed-read';

/**
 * What a league's Set up page offers, its offerings on one slot (#2020, #2693), the games it has left for a contest played on one (#4655) and its event lists, which mark
 * what it already runs (#3960): what a new or changed contest in the league makes stale.
 */
export function contestOfferingReads(leagueId: string): QueryKey[] {
  const path = { path: { id: leagueId } };
  return [readsOf(getCreateContestSetUpQueryKey, path), readsOf(getContestOfferingAtSlotQueryKey, path), readsOf(getChosenGameChoicesQueryKey, path), readsOf(listContestEventsQueryKey, path), ...contestStartReads(leagueId)];
}

/** Every contest's starts in the league (#3960): what a new, moved or deleted contest of the league makes stale. */
export function contestStartReads(leagueId: string): QueryKey[] {
  return [readsOf(listContestStartsQueryKey, { path: { id: leagueId } })];
}

/**
 * What the league can set a contest up as on one event (#2020, #3960, #4569): the contest types in
 * the API's order, each refused with its reason or with its presets and their starts, and the event
 * as the header shows it. The API groups and decides them; Set up shows them as they come. Read once both
 * the league and the event are known, and again when the API says to, as a start closes.
 */
export function useCreateContestSetUpQuery(leagueId: string | undefined, sportEventId: string | undefined) {
  return useQuery(timedRead(readWhenKnown(getCreateContestSetUpOptions, leagueId === undefined || sportEventId === undefined ? null : { path: { id: leagueId }, query: { sportEventId } })));
}
