/**
 * Lock times for integration test data, written the way the app writes them (#3078, epic #3074):
 * the REFRESH_EVENT_LOCKS job's own `LockTimeService`, run against Postgres. A test seeds the
 * starts, which are inputs, and lets the real computation fill each slot's and Game's lock; it never
 * writes a lock by hand (rules/testing-rules.md §1B *Test data sets inputs, never computed values*).
 * After a test moves a start, it runs this again, as the feed's write would queue the job.
 */
import { LockTimeService } from '../../packages/core-api/src/modules/events/lock-time-service';
import { PrismaSportLeagueSeasonRepository } from '../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { getAppPrisma, getPrisma } from './helpers';

/** A time before every start the test data posts, so no lock has passed when the job runs. */
export const BEFORE_EVERY_LOCK = new Date('2000-01-01T00:00:00.000Z');

/** Runs the lock-time job for each event at `now` (by default before any lock has passed). */
export async function refreshEventLocks(sportEventIds: readonly string[], now: Date = BEFORE_EVERY_LOCK): Promise<void> {
  const service = new LockTimeService({ seasons: new PrismaSportLeagueSeasonRepository(getAppPrisma()), now: () => now });
  for (const sportEventId of sportEventIds) await service.refreshEventLocks(sportEventId);
}

/** The lock a Game holds now, as the job wrote it. */
export async function gameLocksAt(gameId: string): Promise<Date | null> {
  return (await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { locksAt: true } })).locksAt;
}
