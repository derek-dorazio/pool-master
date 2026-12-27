import type { Sport } from '@poolmaster/contract';
import { useQueries } from '@tanstack/react-query';
import { listEventsOptions, listEventsQueryKey, type SportEventListResponse } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * Every sport's list of events that can still take a contest: what a write that changes whether
 * an event is on offer (a release, a sport league switched on or off) makes stale.
 */
export function offerableEventReads() {
  // Asked with no sport, the key is a part every sport's list key holds.
  return [readsOf(listEventsQueryKey)];
}

/**
 * A sport's events that can still take a contest, soonest first, as the API decides and orders
 * them (#3142): what the contest types page checks for an event to create each contest type on
 * (#803). One query per sport; none while no sport is on offer (the API needs a sport, #3974).
 * Not what Create contest chooses an event from: that is listContestEvents, one sport league's.
 */
function sportEventsQueryOptions(sport: Sport) {
  return {
    ...listEventsOptions({ query: { sport } }),
    select: (answer: SportEventListResponse) => answer.events,
    retry: false,
  };
}

/** Each sport's events a contest can still be made on, in `sports` order. */
export function useSportEventsQueries(sports: readonly Sport[]) {
  return useQueries({ queries: sports.map((sport) => sportEventsQueryOptions(sport)) });
}
