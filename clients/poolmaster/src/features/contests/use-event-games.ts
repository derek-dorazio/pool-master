import type { QueryKey } from '@tanstack/react-query';
import {
  getEventBracketOptions,
  getEventBracketQueryKey,
  getEventQueryKey,
  listEventFieldTeamsOptions,
  listEventFieldTeamsQueryKey,
  listEventParticipantsOptions,
  listEventParticipantsQueryKey,
  listEventRoundsQueryKey,
  listEventSlotParticipantsQueryKey,
  listEventSlotTiersQueryKey,
  listEventSquaresGamesQueryKey,
  type EventFieldTeamListResponse,
  type SportEventBracketResponse,
  type SportEventParticipantListResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/**
 * Every shared read of one event (#2635): the event, its games, rounds and field, each of its
 * slots' fields and tiers, and the games a squares contest can be played on. What any write to
 * the event makes stale; Commissioner tools, the contest page and the root admin read them alike.
 */
export function sharedEventReads(eventId: string): QueryKey[] {
  const path = { path: { eventId } };
  return [
    readsOf(getEventQueryKey, path),
    readsOf(getEventBracketQueryKey, path),
    readsOf(listEventRoundsQueryKey, path),
    readsOf(listEventParticipantsQueryKey, path),
    readsOf(listEventFieldTeamsQueryKey, path),
    readsOf(listEventSlotParticipantsQueryKey, path),
    readsOf(listEventSlotTiersQueryKey, path),
    readsOf(listEventSquaresGamesQueryKey, path),
  ];
}

function eventAsked(eventId: string) {
  return eventId === '' ? null : { path: { eventId } };
}

/** One event's games (its bracket's matches), the shared read; an empty `eventId` reads nothing. */
export function eventGamesQueryOptions(eventId: string) {
  return {
    ...readWhenKnown(getEventBracketOptions, eventAsked(eventId)),
    select: (answer: SportEventBracketResponse) => answer.matches,
    retry: false,
  };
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
 * One event's whole field, the read the root admin's event pages share: one cache entry per event.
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
