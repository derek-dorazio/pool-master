/**
 * Test slots locked with their event (#3078). The lock writer places a test slot's lock from its
 * start, which is its event's start; unit fixtures that move only the event's start (to put it
 * ahead or behind the clock) read the contest's covered test slots locked at that start here.
 */
import type { Contest, SportEvent } from '@poolmaster/shared/domain';

/** The contest with each covered test slot that has no lock of its own locked at its event's start. */
export function testSlotsLockedAtEventStart(contest: Contest, events: readonly Pick<SportEvent, 'id' | 'startDate'>[]): Contest {
  const startOf = new Map(events.map((event) => [event.id, event.startDate]));
  return {
    ...contest,
    coveredSlots: contest.coveredSlots.map((slot) => (slot.isTestData && slot.locksAt === null && slot.sportEventId !== null
      ? { ...slot, locksAt: startOf.get(slot.sportEventId) ?? null }
      : slot)),
  };
}
