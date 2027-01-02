/**
 * Lock times for test data, written the way the app writes them (#3078, epic #3074): the
 * event derivation's own `LockTimeService` over the Prisma repository. Test data seeds the
 * starts, which are inputs, and lets the real computation fill each slot's and Game's lock; it never
 * writes a lock by hand (rules/testing-rules.md §1B *Test data sets inputs, never computed values*).
 * Seeding writes the locks only: the go-live and reminder jobs a moved lock asks for
 * (CONTEST_LOCKS_MOVED) are left out, so a test's job table holds only the jobs its own steps queue.
 * A test standing in for the clock passing a kickoff (clock-passes.ts) asks for them, as the lock step
 * writes them.
 *
 * Test code only.
 */
import { viaJobHandler } from './in-memory-background-jobs';
import type { Prisma, PrismaClient } from '@prisma/client';
import { NO_JOBS_FOR_WRITE } from '../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { testDomainEvents } from './domain-events';
import { buildLockTimeService } from '../../packages/core-api/src/composition/services';
import { adaptersOver, appClientOver } from './adapters-over';
import { unitOfWork } from '../../packages/core-api/src/core/unit-of-work';
import { unexercised } from './unexercised';
import { JOB_UNIT_OF_WORK } from './system-config';

/** A time before every start test data posts, so no lock has passed when the locks are worked out. */
export const BEFORE_EVERY_LOCK = new Date('2000-01-01T00:00:00.000Z');

/**
 * The seeds' lock refreshes, run one after another. Each opens a unit of work of its own, so a
 * test that seeds many events at once (a query scaling test's twenty) would otherwise open as many
 * transactions at once, each waiting on the small test pool for the connections the others hold.
 */
let seedRefreshes: Promise<unknown> = Promise.resolve();

function oneSeedAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = seedRefreshes.then(work, work);
  seedRefreshes = run.catch(() => undefined);
  return run;
}

/** Test data's locks are inputs to the test, not a change it watches: no follow-up jobs. */
const SEEDING_QUEUES_NO_FOLLOW_UPS = { collectAll: async () => NO_JOBS_FOR_WRITE };

/**
 * Works out the events' locks at `now`, all in one go as a derivation does (by default before any lock has passed), as a write
 * to its starts queues it. With `followUps: 'queued'` it writes the jobs a moved lock asks for too.
 */
export async function refreshEventLockRows(prisma: PrismaClient | Prisma.TransactionClient, sportEventIds: readonly string[], now: Date = BEFORE_EVERY_LOCK, followUps: 'none' | 'queued' = 'none'): Promise<void> {
  if (!('$transaction' in prisma)) throw new Error('Lock times are worked out on the client, as the derivation runs, not inside a transaction.');
  const domainEvents = followUps === 'queued' ? testDomainEvents() : SEEDING_QUEUES_NO_FOLLOW_UPS;
  const service = buildLockTimeService(adaptersOver(prisma), { domainEvents, toldOfLockMove: { lockMovedReach: unexercised('SportEventChangedNotice.lockMovedReach') }, now: () => now });
  const { sportEvents } = adaptersOver(prisma);
  // As the event derivation runs it: the events' row locks first, in the same unit of work (#3080).
  await oneSeedAtATime(() => viaJobHandler(() => unitOfWork(appClientOver(prisma), async () => {
    await sportEvents.lockForWrite(sportEventIds);
    return service.refreshHeldEventLocks(sportEventIds, []);
  }, JOB_UNIT_OF_WORK)));
}

/** The earliest lock of the event's Season slots, as the lock step wrote it: when entries on a contest of the event close. */
export async function eventLocksAt(prisma: PrismaClient, sportEventId: string): Promise<Date> {
  const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { eventSlot: { sportEventId }, locksAt: { not: null } }, select: { locksAt: true }, orderBy: { locksAt: 'asc' }, take: 1 });
  const locksAt = slots[0]?.locksAt;
  if (locksAt == null) throw new Error(`Event ${sportEventId} has no slot lock: run refreshEventLockRows after seeding its starts.`);
  return locksAt;
}

/** Works out the locks of the events a Season slot is played in, after a test dates it. */
export async function refreshSlotLockRows(prisma: PrismaClient | Prisma.TransactionClient, seasonSlotId: string): Promise<void> {
  const events = await prisma.sportEventSlot.findMany({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { sportEventId: true } });
  await refreshEventLockRows(prisma, events.map((event) => event.sportEventId));
}
