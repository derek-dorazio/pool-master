import type { Sport } from '@poolmaster/shared/domain';
import { useQueries } from '@tanstack/react-query';
import { listEventsOptions, listEventsQueryKey, type SportEventListResponse } from '@/lib/api';

/**
 * Every sport's list of events that can still take a contest: what a write that changes whether
 * an event is on offer (a release, a sport league switched on or off) makes stale.
 */
export function offerableEventReads() {
  // Asked with nothing, the key is a part every list's key holds.
  return [listEventsQueryKey()];
}

/**
 * A sport's events that can still take a contest, soonest first, as the API decides and orders
 * them (#3142): what Create contest chooses an event from, and what the contest types page checks for an event to create each contest type on
 * (#803). One query per sport, shared by both; none while no sport is on offer (the list of every
 * sport's events is no read of the web's, so the waiting key reads nothing it could share).
 */
export function sportEventsQueryOptions(sport: Sport | null, enabled: boolean) {
  return {
    ...listEventsOptions({ query: { sport: sport ?? undefined } }),
    select: (answer: SportEventListResponse) => answer.events,
    enabled: enabled && sport !== null,
    retry: false,
  };
}

/** Each sport's events a contest can still be made on, in `sports` order. */
export function useSportEventsQueries(sports: readonly Sport[]) {
  return useQueries({ queries: sports.map((sport) => sportEventsQueryOptions(sport, true)) });
}
