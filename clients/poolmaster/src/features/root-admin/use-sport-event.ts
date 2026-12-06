import { useQuery } from '@tanstack/react-query';
import { getEventBracket, getSeasonSlotBracketSeats, getSeasonSlotGames, listEventPlayerField, listEventSlotTiebreakers } from '@/lib/api';
import { sportEventRoundsQueryOptions } from '@/features/contests/use-bracket-round-label';
import type {
  SportEventPlayerFieldRowDto,
  SportEventRoundMatchDto,
  SeasonSlotBracketSeatsDto,
  SeasonSlotGamesDto,
  SportEventSlotTiebreakerDto,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { eventFieldQueryOptions } from '@/features/contests/use-event-games';
import { sportEventQueryOptions } from '@/features/contests/use-contest-schedule';
import { slotFieldQueryOptions, slotTiersQueryOptions } from '@/features/contests/use-lineup-pick-values';

/**
 * #236 — the tournament screens' reads of one sport event: the event, its round schedule, its
 * field and each slot's tier set (#2044). The field read carries each golfer's valuation (tier and price), standing and
 * per-round golf scores, so the tiers board and the scores page read it too rather than a
 * golf projection of their own.
 */

/**
 * The reads any write to an event reaches (#2635): the root admin's own reads of it (its overview,
 * contests, rounds, ...) and the event's shared reads, which Commissioner tools and the contest
 * page keep under the same keys (the event, its field, every slot's field and tiers). So a root
 * admin's save shows on those screens at once, not after their copies go stale.
 */
export function eventWriteKeys(eventId: string) {
  return [
    QueryKeys.rootAdmin.manageSport.event(eventId),
    QueryKeys.sportEvents.detail(eventId),
  ];
}

/** The reads a change to an event's field reaches: the event's (with every slot's tiers its participants sit in, #2044) and the event list's counts. */
export function fieldWriteKeys(eventId: string) {
  return [...eventWriteKeys(eventId), QueryKeys.rootAdmin.manageSport.events];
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

/** The event's field: the shared read, which the admin pages' saves refresh. */
export function useSportEventFieldQuery(eventId: string) {
  return useQuery(eventFieldQueryOptions(eventId));
}

/** The field's player rows (#2025): each player of a field team, with their team and position. */
/** The event's player rows (#2025), each with its tier in the player set of `seasonSlotId` when one is named (#2054). */
export function useSportEventPlayerFieldQuery(eventId: string, seasonSlotId = '') {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.playerField(eventId, seasonSlotId),
    queryFn: async (): Promise<SportEventPlayerFieldRowDto[]> => {
      const response = await listEventPlayerField({ path: { eventId }, query: seasonSlotId === '' ? {} : { seasonSlotId } });
      if (!response.data?.players) {
        throwApiError(response.error, 'Player field response is missing data.');
      }
      return response.data.players;
    },
    enabled: eventId !== '',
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

export function useSportEventRoundsQuery(eventId: string) {
  return useQuery(sportEventRoundsQueryOptions(eventId));
}

/** Each slot's tiebreaker game and the Games it could be (#2048), for the Slots tab's dialog. */
export function useSportEventSlotTiebreakersQuery(eventId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.slotTiebreakers(eventId),
    queryFn: async (): Promise<SportEventSlotTiebreakerDto[]> => {
      const response = await listEventSlotTiebreakers({ path: { eventId } });
      if (!response.data?.slots) {
        throwApiError(response.error, 'Slot tiebreakers response is missing data.');
      }
      return response.data.slots;
    },
    enabled: eventId !== '',
    retry: false,
  });
}

/** A Season slot's bracket seats (#2182, #2053) and the Season's teams each seed group's seats can take; empty for a slot with none. */
/**
 * A Season slot's confirmed games and the Season's feed games it can take (#2375), read from the
 * provider each time the dialog opens, with the open findings they settle.
 */
export function useSeasonSlotGamesQuery(seasonSlotId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.seasonSlotGames(seasonSlotId),
    queryFn: async (): Promise<SeasonSlotGamesDto> => {
      const response = await getSeasonSlotGames({ path: { seasonSlotId } });
      if (!response.data?.slot) {
        throwApiError(response.error, 'Season slot games response is missing data.');
      }
      return response.data.slot;
    },
    enabled: seasonSlotId !== '',
    retry: false,
  });
}

export function useSeasonSlotBracketSeatsQuery(seasonSlotId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.seasonSlotBracketSeats(seasonSlotId),
    queryFn: async (): Promise<SeasonSlotBracketSeatsDto> => {
      const response = await getSeasonSlotBracketSeats({ path: { seasonSlotId } });
      if (!response.data?.slot) {
        throwApiError(response.error, 'Season slot bracket seats response is missing data.');
      }
      return response.data.slot;
    },
    enabled: seasonSlotId !== '',
    retry: false,
  });
}

/** A bracket event's matches in match-number order (#698); empty until its bracket is loaded. */
export function useSportEventBracketQuery(eventId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.bracket(eventId),
    queryFn: async (): Promise<SportEventRoundMatchDto[]> => {
      const response = await getEventBracket({ path: { eventId } });
      if (!response.data?.matches) {
        throwApiError(response.error, 'Event bracket response is missing data.');
      }
      return response.data.matches;
    },
    enabled: eventId !== '',
    retry: false,
  });
}
