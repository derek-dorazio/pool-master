import { useQuery } from '@tanstack/react-query';
import { listEvents, type SportEventDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** One Season's events, for the Run event sync page (#2003). Reads nothing until a Season is chosen and `enabled`. */
export function useEventSyncEventsQuery(seasonId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.eventSyncEvents(seasonId),
    queryFn: async (): Promise<SportEventDto[]> => {
      const response = await listEvents({ query: { sportLeagueSeasonId: seasonId ?? undefined } });
      if (!response.data?.events) {
        throwApiError(response.error, 'Event list response is missing data.');
      }
      return response.data.events;
    },
    enabled: enabled && seasonId !== null,
    retry: false,
  });
}
