import type { Sport } from '@poolmaster/shared/domain';
import { queryOptions, skipToken, useQueries } from '@tanstack/react-query';
import { listEvents, type SportEventDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * A sport's events that can still take a contest, soonest first, as the API decides and orders
 * them (#3142): what Create contest chooses an event from, and what the contest types page checks for an event to create each contest type on
 * (#803). One query per sport, shared by both; none while no sport is on offer.
 */
export function sportEventsQueryOptions(sport: Sport | null, enabled: boolean) {
  return queryOptions({
    queryKey: QueryKeys.sportEvents.offerable(sport),
    queryFn: sport === null ? skipToken : async (): Promise<SportEventDto[]> => {
      const response = await listEvents({ query: { sport } });
      if (!response.data?.events) {
        throwApiError(response.error, 'Sport event list response is missing data.');
      }
      return response.data.events;
    },
    enabled,
    retry: false,
  });
}

/** Each sport's events a contest can still be made on, in `sports` order. */
export function useSportEventsQueries(sports: readonly Sport[]) {
  return useQueries({ queries: sports.map((sport) => sportEventsQueryOptions(sport, true)) });
}
