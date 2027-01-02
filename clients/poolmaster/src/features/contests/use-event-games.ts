import type { QueryKey } from '@tanstack/react-query';
import {
  getEventScheduleQueryKey,
  getChosenGameChoicesQueryKey,
  getEventQueryKey,
  getGameResultQueryKey,
  listEventFieldTeamsOptions,
  listEventFieldTeamsQueryKey,
  listEventParticipantsOptions,
  listEventParticipantsQueryKey,
  listEventRoundsQueryKey,
  listEventSlotParticipantsQueryKey,
  listEventSlotTiersQueryKey,
  type EventFieldTeamListResponse,
  type SportEventParticipantListResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/**
 * Every shared read of one event (#2635): the event, its games and their results, rounds and field, each of its
 * slots' fields and tiers, and every league's choice of a game to play a contest on. What any write to
 * the event makes stale; Commissioner tools, the contest page and the root admin read them alike.
 */
export function sharedEventReads(eventId: string): QueryKey[] {
  const path = { path: { eventId } };
  return [
    readsOf(getEventQueryKey, path),
    readsOf(getEventScheduleQueryKey, path),
    readsOf(getGameResultQueryKey, path),
    readsOf(listEventRoundsQueryKey, path),
    readsOf(listEventParticipantsQueryKey, path),
    readsOf(listEventFieldTeamsQueryKey, path),
    readsOf(listEventSlotParticipantsQueryKey, path),
    readsOf(listEventSlotTiersQueryKey, path),
    readsOf(getChosenGameChoicesQueryKey, { query: { sportEventId: eventId } }),
  ];
}

function eventAsked(eventId: string) {
  return eventId === '' ? null : { path: { eventId } };
}

/**
 * Who is on one event's field, by field row: the names a member's screen shows for a pick or a game's
 * sides. An empty `eventId` reads nothing.
 *
 * Don't use for: a root admin's field (use `eventFieldQueryOptions`), or a slot's pick page (use
 * `slotFieldQueryOptions`).
 */
export function eventFieldTeamsQueryOptions(eventId: string) {
  return {
    ...readWhenKnown(listEventFieldTeamsOptions, eventAsked(eventId)),
    select: (answer: EventFieldTeamListResponse) => answer.teams,
    retry: false,
  };
}

/**
 * One event's whole field, for the root admin's field tab: one cache entry per event.
 * An empty `eventId` reads nothing. Root admin only.
 *
 * Don't use for: naming an event's teams on a member's screen (use `eventFieldTeamsQueryOptions`).
 */
export function eventFieldQueryOptions(eventId: string) {
  return {
    ...readWhenKnown(listEventParticipantsOptions, eventAsked(eventId)),
    select: (answer: SportEventParticipantListResponse) => answer.participants,
    retry: false,
  };
}
