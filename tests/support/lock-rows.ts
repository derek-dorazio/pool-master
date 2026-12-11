/**
 * Lock times for test data, written the way the app writes them (#3078, epic #3074): the
 * REFRESH_EVENT_LOCKS job's own `LockTimeService` over the Prisma repository. Test data seeds the
 * starts, which are inputs, and lets the real computation fill each slot's and Game's lock; it never
 * writes a lock by hand (rules/testing-rules.md §1B *Test data sets inputs, never computed values*).
 *
 * Test code only.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { PrismaSportLeagueSeasonRepository } from '../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { LockTimeService } from '../../packages/core-api/src/modules/events/lock-time-service';
import { testDomainEvents } from './domain-events';

/** A time before every start test data posts, so no lock has passed when the job runs. */
export const BEFORE_EVERY_LOCK = new Date('2000-01-01T00:00:00.000Z');

/** Runs the lock-time job for each event at `now` (by default before any lock has passed), as a write to its starts queues it. */
export async function refreshEventLockRows(prisma: PrismaClient | Prisma.TransactionClient, sportEventIds: readonly string[], now: Date = BEFORE_EVERY_LOCK): Promise<void> {
  if (!('$transaction' in prisma)) throw new Error('Lock times are worked out on the client, as the job runs, not inside a transaction.');
  const service = new LockTimeService({ seasons: new PrismaSportLeagueSeasonRepository(prisma), domainEvents: testDomainEvents(), now: () => now });
  for (const sportEventId of sportEventIds) await service.refreshEventLocks(sportEventId);
}

/** The earliest lock of the event's Season slots, as the job wrote it: when entries on a contest of the event close. */
export async function eventLocksAt(prisma: PrismaClient, sportEventId: string): Promise<Date> {
  const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { eventSlot: { sportEventId }, locksAt: { not: null } }, select: { locksAt: true }, orderBy: { locksAt: 'asc' }, take: 1 });
  const locksAt = slots[0]?.locksAt;
  if (locksAt == null) throw new Error(`Event ${sportEventId} has no slot lock: run refreshEventLockRows after seeding its starts.`);
  return locksAt;
}

/** Runs the lock-time job for the events a Season slot is played in, after a test dates it. */
export async function refreshSlotLockRows(prisma: PrismaClient | Prisma.TransactionClient, seasonSlotId: string): Promise<void> {
  const events = await prisma.sportEventSlot.findMany({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { sportEventId: true } });
  await refreshEventLockRows(prisma, events.map((event) => event.sportEventId));
}
