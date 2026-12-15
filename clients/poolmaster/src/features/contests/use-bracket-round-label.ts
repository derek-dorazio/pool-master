import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { roundLabels } from '@poolmaster/shared/display-strings';
import type { RoundName } from '@poolmaster/shared/domain';
import type { QueryKey } from '@tanstack/react-query';
import {
  getSportLeagueOptions,
  getSportLeagueQueryKey,
  listEventRoundsOptions,
  type SportEventRoundListResponse,
  type SportLeagueResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A sport league's own read, or with no `sportLeagueId` every one's: what a write to a sport league makes stale. */
export function sportLeagueReads(sportLeagueId?: string): QueryKey[] {
  return [readsOf(getSportLeagueQueryKey, sportLeagueId === undefined ? {} : { path: { sportLeagueId } })];
}

/** A sport league's shared read; an empty `sportLeagueId` reads nothing. */
export function sportLeagueQueryOptions(sportLeagueId: string) {
  return {
    ...readWhenKnown(getSportLeagueOptions, sportLeagueId === '' ? null : { path: { sportLeagueId } }),
    select: (answer: SportLeagueResponse) => answer.sportLeague,
    retry: false,
    // A league's reference data changes only when an admin edits it.
    staleTime: 5 * 60_000,
  };
}

/**
 * An event's rounds, each with the slot it is played in (#2006). One read, among the event's
 * shared reads, so the admin screens and the contest screens share it. An empty `eventId` reads nothing.
 */
export function sportEventRoundsQueryOptions(eventId: string) {
  return {
    ...readWhenKnown(listEventRoundsOptions, eventId === '' ? null : { path: { eventId } }),
    select: (answer: SportEventRoundListResponse) => answer.rounds,
    retry: false,
  };
}

/**
 * What an event's rounds are called (#2006): each by the slot it is played in ("Sweet 16", "Super
 * Bowl", "Week 14"), and rounds that share a slot (a golf tournament's) by number, with whether
 * they are still loading. A screen waits while they load, so a round never shows as "Round N"
 * first (#2198, #2200). An empty `eventId` reads nothing and is not loading; a failed read is not
 * loading either, and its rounds read "Round N".
 */
export function useEventRoundNames(eventId: string): { nameOfRound: RoundName; isLoading: boolean } {
  const roundsQuery = useQuery(sportEventRoundsQueryOptions(eventId));
  const nameOfRound = useMemo(() => roundLabels(roundsQuery.data ?? []), [roundsQuery.data]);
  return { nameOfRound, isLoading: roundsQuery.isLoading };
}
