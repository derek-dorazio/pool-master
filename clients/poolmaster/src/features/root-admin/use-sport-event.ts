import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  getEventOverviewQueryKey,
  getEventScheduleOptions,
  getGameResultOptions,
  getEventSlotTierSettingsOptions,
  getEventSlotTierSettingsQueryKey,
  getSeasonSlotBracketSeatsOptions,
  getSeasonSlotGamesOptions,
  listEventBracketTeamsOptions,
  listEventBracketTeamsQueryKey,
  listEventContestsQueryKey,
  listEventParticipantAdminActionsOptions,
  listEventPlayerFieldOptions,
  listEventPlayerFieldQueryKey,
  listEventSlotStatusMovesOptions,
  listEventSlotStatusMovesQueryKey,
  listEventSlotTiebreakersOptions,
  listEventSlotTiebreakersQueryKey,
  type GameResultResponse,
  type GetSeasonSlotBracketSeatsResponse,
  type SportEventScheduleResponse,
  type GetSeasonSlotGamesResponse,
  type ListEventBracketTeamsResponse,
  type ListEventPlayerFieldResponse,
  type ListEventSlotStatusMovesResponse,
  type ListEventSlotTiebreakersResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import { sportEventRoundsQueryOptions } from '@/features/contests/use-bracket-round-label';
import { sharedEventReads, eventFieldQueryOptions } from '@/features/contests/use-event-games';
import { sportEventQueryOptions } from '@/features/contests/use-contest-schedule';
import { slotFieldQueryOptions, slotTiersQueryOptions } from '@/features/contests/slot-set-query-options';
import { syncFindingReads } from './sync-finding-reads';
import { leagueEventOverviewReads } from './use-sport-league-page';

/**
 * #236 — the tournament screens' reads of one sport event: the event, its round schedule, its
 * field and each slot's tier set (#2044). The field read carries each golfer's valuation (its tier), standing and
 * per-round golf scores, so the tiers board and the scores page read it too rather than a
 * golf projection of their own.
 */

/**
 * The reads any write to an event reaches (#2635): the root admin's own reads of it (its overview,
 * contests, rounds, ...) and the event's shared reads, which Commissioner tools and the contest
 * page keep under the same keys (the event, its field, every slot's field and tiers). So a root
 * admin's save shows on those screens at once, not after their copies go stale.
 */
export function eventWriteKeys(eventId: string): QueryKey[] {
  return [...eventAdminReads(eventId), ...sharedEventReads(eventId)];
}

/**
 * The root admin's own reads of one event: its overview,
 * contests, player rows, its matches' teams, slot tiebreakers, status moves and price previews, and
 * the findings, which a write to an event can raise or resolve (a slot's status, its seats, its
 * tiers and prices).
 */
function eventAdminReads(eventId: string): QueryKey[] {
  const asked = { path: { eventId } };
  return [
    readsOf(getEventOverviewQueryKey, asked),
    readsOf(listEventContestsQueryKey, asked),
    readsOf(listEventPlayerFieldQueryKey, asked),
    readsOf(listEventBracketTeamsQueryKey, asked),
    readsOf(listEventSlotTiebreakersQueryKey, asked),
    readsOf(listEventSlotStatusMovesQueryKey, asked),
    readsOf(getEventSlotTierSettingsQueryKey, asked),
    ...syncFindingReads(),
  ];
}

/** The reads a change to an event's field reaches: the event's (with every slot's tiers its participants sit in, #2044) and the event list's counts. */
export function fieldWriteKeys(eventId: string) {
  return [...eventWriteKeys(eventId), ...leagueEventOverviewReads()];
}

/**
 * The reads an auto-assign of a slot's tiers or prices reaches (#1409): the assignments land on
 * the field's valuations, and the event and its overview carry its pricing and readiness.
 */
export function valuationWriteKeys(eventId: string) {
  return eventWriteKeys(eventId);
}

/** The event (#2635): the shared read, kept fresh on the admin pages, where every visit reads it again. */
export function useSportEventQuery(eventId: string) {
  return useQuery({ ...sportEventQueryOptions(eventId), staleTime: 0 });
}

/**
 * The event's whole field, for the root admin's field tab, which its saves refresh.
 *
 * Don't use for: naming the teams of the event's matches (use `useSportEventBracketTeamsQuery`).
 */
export function useSportEventFieldQuery(eventId: string) {
  return useQuery(eventFieldQueryOptions(eventId));
}

/**
 * The teams of the event's matches, each with its name and seed: what the matches card and the slot
 * dialog label a match with. Root admin only.
 *
 * Don't use for: a price, tier or result (use `useSportEventFieldQuery`).
 */
export function useSportEventBracketTeamsQuery(eventId: string) {
  return useQuery({
    ...readWhenKnown(listEventBracketTeamsOptions, eventId === '' ? null : { path: { eventId } }),
    select: (answer: ListEventBracketTeamsResponse) => answer.teams,
    retry: false,
  });
}

/** The event's player rows (#2025), each with its tier in the player set of `seasonSlotId` when one is named (#2054). */
export function useSportEventPlayerFieldQuery(eventId: string, seasonSlotId = '') {
  return useQuery({
    ...readWhenKnown(
      listEventPlayerFieldOptions,
      eventId === '' ? null : { path: { eventId }, query: seasonSlotId === '' ? {} : { seasonSlotId } },
    ),
    select: (answer: ListEventPlayerFieldResponse) => answer.players,
    retry: false,
  });
}

/** One slot's field (#2044): its rows with that slot's tiers and prices; the shared read (#2635). */
export function useSportEventSlotFieldQuery(eventId: string, seasonSlotId: string) {
  return useQuery({ ...slotFieldQueryOptions(eventId, seasonSlotId), staleTime: 0 });
}

/** One slot's tiers (#2044), in tier order; the shared read (#2635). */
export function useSportEventSlotTiersQuery(eventId: string, seasonSlotId: string) {
  return useQuery({ ...slotTiersQueryOptions(eventId, seasonSlotId), staleTime: 0 });
}

/** What a root admin may set of one slot's tiers (#3289), as they are now; not read while no slot is named. */
export function useSportEventSlotTierSettingsQuery(eventId: string, seasonSlotId: string) {
  return useQuery({ ...readWhenKnown(getEventSlotTierSettingsOptions, seasonSlotId === '' ? null : { path: { eventId, seasonSlotId } }), staleTime: 0 });
}

export function useSportEventRoundsQuery(eventId: string) {
  return useQuery(sportEventRoundsQueryOptions(eventId));
}

/** Each slot's tiebreaker game and the Games it could be (#2048), for the Slots tab's dialog. */
export function useSportEventSlotTiebreakersQuery(eventId: string) {
  return useQuery({
    ...readWhenKnown(listEventSlotTiebreakersOptions, eventId === '' ? null : { path: { eventId } }),
    select: (answer: ListEventSlotTiebreakersResponse) => answer.slots,
    retry: false,
  });
}

/**
 * What each status a root admin may set the slot to now will do (#3300), read when a confirm
 * opens and again each time one does: the counts are the API's, as of the read.
 */
export function useEventSlotStatusMovesQuery(eventId: string, seasonSlotId: string, enabled: boolean) {
  return useQuery({
    ...listEventSlotStatusMovesOptions({ path: { eventId, seasonSlotId } }),
    select: (answer: ListEventSlotStatusMovesResponse) => answer.moves,
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/**
 * What each status a root admin may set a field row to now will do (#3300), read while its dialog
 * is open and again each time a confirm opens: the moves and counts are the API's, as of the read.
 */
export function useEventParticipantAdminActionsQuery(eventId: string, sportEventParticipantId: string) {
  return useQuery({
    ...listEventParticipantAdminActionsOptions({ path: { eventId, sportEventParticipantId } }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/**
 * A Season slot's confirmed games and the Season's feed games it can take (#2375), read from the
 * provider each time the dialog opens, with the open findings they settle.
 */
export function seasonSlotGamesQueryOptions(seasonSlotId: string) {
  return {
    ...getSeasonSlotGamesOptions({ path: { seasonSlotId } }),
    select: (answer: GetSeasonSlotGamesResponse) => answer.slot,
    retry: false,
  };
}

/** A Season slot's bracket seats (#2182, #2053) and the Season's teams each seed group's seats can take; empty for a slot with none. */
export function useSeasonSlotBracketSeatsQuery(seasonSlotId: string) {
  return useQuery({
    ...readWhenKnown(getSeasonSlotBracketSeatsOptions, seasonSlotId === '' ? null : { path: { seasonSlotId } }),
    select: (answer: GetSeasonSlotBracketSeatsResponse) => answer.slot,
    retry: false,
  });
}

/** An event's matches as they are scheduled, with who won each and no score (#698); empty until its bracket is loaded. */
export function useSportEventScheduleQuery(eventId: string) {
  return useQuery({
    ...readWhenKnown(getEventScheduleOptions, eventId === '' ? null : { path: { eventId } }),
    select: (answer: SportEventScheduleResponse) => answer.matches,
    retry: false,
  });
}

/** One game's score, shoot-out and period scores (#4177), read when its match is opened; an event's games come from `useSportEventScheduleQuery`. */
export function useGameResultQuery(eventId: string, gameId: string) {
  return useQuery({
    ...getGameResultOptions({ path: { eventId, gameId } }),
    select: (answer: GameResultResponse) => answer.result,
    retry: false,
  });
}
