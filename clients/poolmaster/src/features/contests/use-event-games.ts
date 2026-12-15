import { getEventBracket, listEventParticipants, type SportEventRoundMatchDto, type SportEventParticipantDto } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/** One event's games (its bracket's matches), the shared read; an empty `eventId` reads nothing. */
export function eventGamesQueryOptions(eventId: string) {
  return {
    queryKey: QueryKeys.sportEvents.games(eventId),
    queryFn: async (): Promise<SportEventRoundMatchDto[]> => {
      const response = await getEventBracket({ path: { eventId } });
      return response.data.matches;
    },
    enabled: eventId !== '',
    retry: false,
  };
}

/**
 * One event's field, the shared read every page of the event uses: one cache entry per event,
 * which each page narrows with `select` as it needs. An empty `eventId` reads nothing.
 */
export function eventFieldQueryOptions(eventId: string) {
  return {
    queryKey: QueryKeys.sportEvents.field(eventId),
    queryFn: async (): Promise<SportEventParticipantDto[]> => {
      const response = await listEventParticipants({ path: { eventId } });
      return response.data.participants;
    },
    enabled: eventId !== '',
    retry: false,
  };
}
