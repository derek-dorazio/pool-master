import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { roundLabels } from '@poolmaster/contract/display-strings';
import type { RoundName } from '@poolmaster/contract';
import {
  listEventRoundsOptions,
  type SportEventRoundListResponse,
} from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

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
