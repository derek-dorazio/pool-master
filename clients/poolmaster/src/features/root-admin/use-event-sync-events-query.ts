import { skipToken, useQuery } from '@tanstack/react-query';
import type { EventSyncKind } from '@poolmaster/shared/domain';
import { listSyncableEvents, type SportEventDto } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/**
 * The events of one Season that can run `kind` now, for the Run event sync page (#2003, #3136): the
 * API answers the list, so the page filters nothing. Reads nothing until a Season is chosen.
 */
export function useEventSyncEventsQuery(seasonId: string | null, kind: EventSyncKind) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.eventSyncEvents(seasonId, kind),
    queryFn: seasonId === null ? skipToken : async (): Promise<SportEventDto[]> => {
      const response = await listSyncableEvents({ query: { sportLeagueSeasonId: seasonId, kind } });
      return response.data.events;
    },
    retry: false,
  });
}
