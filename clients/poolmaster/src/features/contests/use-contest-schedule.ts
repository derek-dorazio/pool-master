import { useQuery } from '@tanstack/react-query';
import { getEventOptions, type ContestDto, type SportEventResponse } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { eventOfLastSlot } from './contest-events';

export type ContestSchedule = {
  startsAt: string;
  endsAt: string | null;
};

type ScheduledContest = Pick<ContestDto, 'sportEvents' | 'coveredSlots' | 'startsAt' | 'endsAt'>;

/**
 * One sport event, the shared read: the event is cached whole, and every contest on the same
 * event shares one read. An empty `eventId` reads nothing.
 */
export function sportEventQueryOptions(eventId: string) {
  return {
    ...readWhenKnown(getEventOptions, eventId === '' ? null : { path: { eventId } }),
    select: (answer: SportEventResponse) => answer.event,
    retry: false,
    staleTime: 5 * 60_000,
  };
}

/**
 * When a contest runs: its `startsAt`, the cutoff the API computes from its first covered Game
 * (#2015), and its own `endsAt` once it settles, else its last event's scheduled end (#713), both
 * carried on the contest, so the schedule reads no event (#1198). No start yet (its first game is
 * not scheduled) is no schedule.
 */
export function contestSchedule(contest: ScheduledContest | undefined): ContestSchedule | null {
  const startsAt = contest?.startsAt;
  if (!contest || !startsAt) {
    return null;
  }
  return { startsAt, endsAt: contest.endsAt ?? eventOfLastSlot(contest)?.endDate ?? null };
}

/** When a listed contest closes to entries and goes live: the API's computed `startsAt` (#2015), or null before its first game is scheduled. */
export function listedContestStartsAt(contest: Pick<ContestDto, 'startsAt'>): string | null {
  return contest.startsAt ?? null;
}

/** One event, the shared read a contest's pages use; an empty `eventId` reads nothing. */
export function useContestEventQuery(eventId: string) {
  return useQuery(sportEventQueryOptions(eventId));
}
