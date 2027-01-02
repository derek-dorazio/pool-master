import { skipToken } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { contestSchedule, sportEventQueryOptions } from './use-contest-schedule';

describe('when a contest runs', () => {
  const contest = { sportEvents: [], coveredSlots: [], startsAt: '2026-04-09T12:00:00.000Z', endsAt: null };

  it('has no schedule before its first game is placed, nor before the contest is read', () => {
    expect(contestSchedule({ ...contest, startsAt: null })).toBeNull();
    expect(contestSchedule(undefined)).toBeNull();
  });

  it('runs from its own start to its own end once it settles, and to no known end before', () => {
    expect(contestSchedule({ ...contest, endsAt: '2026-04-12T22:00:00.000Z' })).toEqual({ startsAt: contest.startsAt, endsAt: '2026-04-12T22:00:00.000Z' });
    expect(contestSchedule(contest)).toEqual({ startsAt: contest.startsAt, endsAt: null });
  });
});

describe('one sport event\'s read', () => {
  it('asks for the event it is given, and for nothing while there is none to name', () => {
    expect(sportEventQueryOptions('event-1').queryFn).not.toBe(skipToken);
    expect(sportEventQueryOptions('').queryFn).toBe(skipToken);
  });
});
