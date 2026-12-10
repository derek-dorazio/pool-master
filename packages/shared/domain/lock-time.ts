/**
 * Lock times (#3077, epic #3074): the moment entries and picks on a Season slot or Game close,
 * which Poolmaster owns apart from the feed's start. A lock is worked out from the start by the
 * sport league's lock profile, follows the start while it is still ahead, and is never rewritten once
 * it has passed, so a game postponed or moved after its lock stays locked. A start that goes
 * missing keeps the last lock, and a weaker lock (from a date window) never replaces a stronger one
 * (from a timed start). `LockTimeService` is the one writer; every reader asks `isLocked`.
 */
import { calendarDayIn, wallClockInstant } from './calendar-weeks';
import { LockSource, LockSourceOrder, SeasonSlotStatus } from './enums';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A sport league's lock profile, as the lock rule reads it (`PlatformLockProfile`). */
export interface LockProfile {
  /** Minutes before a timed start that entries close. */
  leadMinutes: number;
  /** For a slot dated only by its window: days before its first day that it locks. */
  fallbackDaysBefore: number;
  /** And at what time of day, in minutes after midnight in the sport league's time zone. */
  fallbackMinuteOfDay: number;
}

/** A lock: when entries and picks close, and where that came from. */
export interface LockTime {
  locksAt: Date;
  lockSource: LockSource;
}

/**
 * What a lock is worked out from: a start fed with its time of day (a Game's kickoff, a slot's
 * posted start), or the first instant of a slot's date window when nothing else dates it. A start
 * fed as a day only (`LockSource.START_DATE`) is read once its precision is stored (#3068).
 */
export type LockStart =
  | { kind: typeof LockSource.START_TIME; startsAt: Date }
  | { kind: typeof LockSource.WINDOW; windowStartsAt: Date };

/**
 * The lock a start gives under a profile, in the sport league's time zone: a timed start less the
 * lead; a window's first day (as the league's calendar reads it), less the fallback days, at the
 * fallback time of day.
 */
export function lockTimeOf(start: LockStart, profile: LockProfile, timeZone: string): LockTime {
  switch (start.kind) {
    case LockSource.START_TIME:
      return { locksAt: new Date(start.startsAt.getTime() - profile.leadMinutes * MINUTE_MS), lockSource: LockSource.START_TIME };
    case LockSource.WINDOW: {
      const day = calendarDayIn(start.windowStartsAt, timeZone) - profile.fallbackDaysBefore * DAY_MS;
      return { locksAt: wallClockInstant(day + profile.fallbackMinuteOfDay * MINUTE_MS, timeZone), lockSource: LockSource.WINDOW };
    }
  }
}

/** The one "locked" rule: a lock that is set and at or before `now`. With no lock yet, nothing is locked (and nothing takes entries, #3078). */
export function isLocked(lock: { locksAt: Date | null }, now: Date): boolean {
  return lock.locksAt !== null && lock.locksAt.getTime() <= now.getTime();
}

/**
 * The lock to write in place of `current`, given the lock the start gives now (`candidate`), or
 * null to leave it as it is:
 * - a lock that has passed is never rewritten;
 * - a missing candidate (the start went missing) never clears a lock;
 * - a root admin's lock is kept, unless the start now gives an earlier one, which wins so nobody
 *   picks after the start;
 * - a weaker candidate never replaces a stronger lock (`LockSourceOrder`);
 * - otherwise the lock follows the start, earlier or later.
 */
export function nextLock(current: LockTime | null, candidate: LockTime | null, now: Date): LockTime | null {
  if (current !== null && isLocked(current, now)) return null;
  if (candidate === null) return null;
  if (current === null) return candidate;
  if (current.lockSource === LockSource.ADMIN) {
    return candidate.locksAt.getTime() < current.locksAt.getTime() ? candidate : null;
  }
  if (LockSourceOrder.orderIndex[candidate.lockSource] < LockSourceOrder.orderIndex[current.lockSource]) return null;
  const same = candidate.locksAt.getTime() === current.locksAt.getTime() && candidate.lockSource === current.lockSource;
  return same ? null : candidate;
}

/** The earliest of some locks, or null for none: a slot's lock from its Games' (`LockTimeService`). */
export function earliestLock(locks: readonly LockTime[]): LockTime | null {
  return locks.reduce<LockTime | null>((earliest, lock) => (earliest === null || lock.locksAt.getTime() < earliest.locksAt.getTime() ? lock : earliest), null);
}

/**
 * The next slot still to lock (#3078), or null when none is ahead: of the slots whose lock has not
 * passed, the one locking earliest, the first in play order on a tie, so callers pass the slots in
 * play order. A cancelled slot, and one with no lock yet, is no next slot: a contest made now starts
 * at the slot this names. The start-time twin for auto release is `slotToStartNext`.
 */
export function slotToLockNext<Slot extends { status: SeasonSlotStatus; locksAt: Date | null }>(slots: readonly Slot[], now: Date): Slot | null {
  return slots.reduce<Slot | null>((soonest, slot) => (
    slot.status === SeasonSlotStatus.CANCELLED || slot.locksAt === null || isLocked(slot, now)
      || (soonest?.locksAt != null && soonest.locksAt.getTime() <= slot.locksAt.getTime())
      ? soonest
      : slot
  ), null);
}
