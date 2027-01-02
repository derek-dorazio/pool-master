import { SyncIntervalUnit } from '@poolmaster/contract';

/** How often a sync runs in one Season state, as the schedule stores it: in seconds or in minutes. Seconds win where both are given. */
export interface StoredSyncInterval {
  intervalMinutes?: number | undefined;
  intervalSeconds?: number | undefined;
}

/** The same interval read: the unit it is set in, the number of them, and its length in seconds. */
export interface SyncInterval {
  unit: SyncIntervalUnit;
  every: number;
  everySeconds: number;
}

/**
 * Reads a stored sync interval (#4402). The one reading: the scheduler waits this long, and the
 * schedule's answer says it. The schedule's schema refuses an interval that names neither unit, so
 * one is a fault here, never a wait somebody guessed.
 */
export function syncIntervalOf({ intervalMinutes, intervalSeconds }: StoredSyncInterval): SyncInterval {
  if (intervalSeconds !== undefined) return { unit: SyncIntervalUnit.SECONDS, every: intervalSeconds, everySeconds: intervalSeconds };
  if (intervalMinutes !== undefined) return { unit: SyncIntervalUnit.MINUTES, every: intervalMinutes, everySeconds: intervalMinutes * 60 };
  throw new Error('A sync interval names neither minutes nor seconds.');
}
