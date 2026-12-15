import { useQuery } from '@tanstack/react-query';
import type { EventSyncKind } from '@poolmaster/shared/domain';
import { listSyncableEventsOptions, type ListSyncableEventsResponse } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

/**
 * The events of one Season that can run `kind` now, for the Run event sync page (#2003, #3136): the
 * API answers the list, so the page filters nothing. Reads nothing until a Season is chosen.
 */
export function useEventSyncEventsQuery(seasonId: string | null, kind: EventSyncKind) {
  return useQuery({
    ...readWhenKnown(listSyncableEventsOptions, seasonId === null ? null : { query: { sportLeagueSeasonId: seasonId, kind } }),
    select: (answer: ListSyncableEventsResponse) => answer.events,
    retry: false,
  });
}
