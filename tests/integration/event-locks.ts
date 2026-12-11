/**
 * Lock times for integration test data (#3078): the lock-time job run against Postgres
 * (`refreshEventLockRows`). After a test moves a start, it runs this again, as the feed's write
 * would queue the job.
 */
import { BEFORE_EVERY_LOCK, refreshEventLockRows } from '../support/lock-rows';
import { getAppPrisma, getPrisma } from './helpers';

/**
 * Runs the lock-time job for each event at `now` (by default before any lock has passed). With
 * `followUps: 'queued'`, for the clock passing a start, it writes the go-live and reminder jobs a
 * moved lock asks for too (`refreshEventLockRows`).
 */
export async function refreshEventLocks(sportEventIds: readonly string[], now: Date = BEFORE_EVERY_LOCK, followUps: 'none' | 'queued' = 'none'): Promise<void> {
  await refreshEventLockRows(getAppPrisma(), sportEventIds, now, followUps);
}

/** The lock a Game holds now, as the job wrote it. */
export async function gameLocksAt(gameId: string): Promise<Date | null> {
  return (await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { locksAt: true } })).locksAt;
}
