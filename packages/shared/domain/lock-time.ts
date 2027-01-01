/**
 * Lock times (#3077, epic #3074): the moment entries and picks on a Season slot or Game close,
 * which Poolmaster owns apart from the feed's start. A lock is worked out from the start by the
 * sport league's lock profile, follows the start while it is still ahead, and is never rewritten once
 * it has passed, so a game postponed or moved after its lock stays locked. A start that goes
 * missing keeps the last lock, and a weaker lock (from a date window) never replaces a stronger one
 * (from a timed start). `LockTimeService` is the one writer; every reader asks `isLocked`.
 */
import { calendarDayIn, wallClockInstant } from './calendar-weeks';
import { DAY_MS, HOUR_MS, MINUTE_MS } from './durations';
import { LockSource, LockSourceOrder, SeasonSlotStatus, StartPrecision } from '@poolmaster/contract';

/** A sport league's lock profile, as the lock rule reads it (`PlatformLockProfile`). */
export interface LockProfile {
  /** Minutes before a timed start that entries close. */
  leadMinutes: number;
  /** For a slot dated only by its window: days before its first day that it locks. */
  fallbackDaysBefore: number;
  /** And at what time of day, in minutes after midnight in the sport league's time zone. */
  fallbackMinuteOfDay: number;
}

/** A platform lock profile (#3080): a lock rule seeded by migration, which a sport league names by id. */
export interface PlatformLockProfile extends LockProfile {
  id: string;
  /** Its key: STANDARD, EARLY_START. Migrations and test data find a profile by it. */
  code: string;
  /** Plain English for agents and root admins. */
  description: string;
}

/** A lock: when entries and picks close, and where that came from. */
export interface LockTime {
  locksAt: Date;
  lockSource: LockSource;
}

/**
 * A lock worked out from a start, as `nextLock` weighs it (#3694): a day-only start's lock carries
 * that day in the sport league's zone (`dayOnlyDay`), so the rule can tell a feed that dropped the
 * time of the same start (the timed lock stays) from one that moved it to another day (it does not).
 */
export interface LockCandidate extends LockTime {
  /**
   * Where a timed lock of a start on that same day falls (`sameDayLocks`): the day less the
   * profile's lead, so a start just after local midnight, whose timed lock falls the evening
   * before, still reads as the same day.
   */
  startDay?: { begins: Date; ends: Date };
}

/** The span in which a timed start on a day-only start's day would lock under the profile: the day (`dayOnlyDay`), less the lead. */
function sameDayLocks(storedDay: Date, profile: LockProfile, timeZone: string): { begins: Date; ends: Date } {
  const { begins, ends } = dayOnlyDay(storedDay, timeZone);
  const lead = profile.leadMinutes * MINUTE_MS;
  return { begins: new Date(begins.getTime() - lead), ends: new Date(ends.getTime() - lead) };
}

/**
 * What a lock is worked out from: a start fed with its time of day (a Game's kickoff, a slot's
 * posted start); a start fed as a day only (`StartPrecision.DATE`, #3068), stored at 00:00 UTC of
 * that day; or the first instant of a slot's date window when nothing else dates it.
 */
export type LockStart =
  | { kind: typeof LockSource.START_TIME; startsAt: Date }
  | { kind: typeof LockSource.START_DATE; startsOn: Date }
  | { kind: typeof LockSource.WINDOW; windowStartsAt: Date };

/** The lock start a fed start gives: by its time with DATE_TIME, by its day alone with DATE (#3068). */
export function lockStartOf(start: { at: Date; precision: StartPrecision }): LockStart {
  return start.precision === StartPrecision.DATE
    ? { kind: LockSource.START_DATE, startsOn: start.at }
    : { kind: LockSource.START_TIME, startsAt: start.at };
}

/** The calendar day a day-only start or end names, in the sport league's time zone: from its local midnight to the next. */
export interface DayOnlyDay {
  begins: Date;
  ends: Date;
  /**
   * The same calendar day in any zone (#2781): from its first midnight on Earth (UTC+14) to its last
   * day's end (UTC-12). A feed dates an event by its venue's calendar, whose zone is not the league's,
   * so a moment of its play on that date lies inside this span, wherever it is played.
   */
  anywhere: { begins: Date; ends: Date };
}

/**
 * The most a zone's day begins or ends away from the same day in UTC (UTC+14 to UTC-12). A database
 * read cannot work out each row's zone, so it takes a day-only start or end this much either side of
 * its stored day and narrows each row by `dayOnlyDay` (#3097, #3098, #3570).
 */
export const DAY_ONLY_BAND_MS = 14 * HOUR_MS;

/** How long after the same day in UTC the westernmost zone's day ends (UTC-12). */
const WESTERNMOST_OFFSET_MS = 12 * HOUR_MS;

/**
 * The one owner of a day-only day (#3097, #3098, #3570): a start or end fed as a day only
 * (`StartPrecision.DATE`) is stored at 00:00 UTC of that calendar day, and means that day as the sport
 * league's calendar reads it, as the lock does. Every reader of when such a day begins or ends (a
 * slot due to start, the scores window, the overdue wait, a slot's end) asks here; nothing reads the
 * stored instant as a time. It never says play has started: a day only says when play may start.
 */
export function dayOnlyDay(storedDay: Date, timeZone: string): DayOnlyDay {
  const day = calendarDayIn(storedDay, 'UTC');
  return {
    begins: wallClockInstant(day, timeZone),
    ends: wallClockInstant(day + DAY_MS, timeZone),
    anywhere: { begins: new Date(day - DAY_ONLY_BAND_MS), ends: new Date(day + DAY_MS + WESTERNMOST_OFFSET_MS) },
  };
}

/**
 * The lock a start gives under a profile, in the sport league's time zone: a timed start less the
 * lead; a day-only start's day, or a window's first day (as the league's calendar reads it), less the
 * fallback days, at the fallback time of day. A day-only start is that calendar day as fed, never a
 * midnight UTC instant read in the league's zone.
 */
export function lockTimeOf(start: LockStart, profile: LockProfile, timeZone: string): LockCandidate {
  switch (start.kind) {
    case LockSource.START_TIME:
      return { locksAt: new Date(start.startsAt.getTime() - profile.leadMinutes * MINUTE_MS), lockSource: LockSource.START_TIME };
    case LockSource.START_DATE:
      return { locksAt: fallbackLock(calendarDayIn(start.startsOn, 'UTC'), profile, timeZone), lockSource: LockSource.START_DATE, startDay: sameDayLocks(start.startsOn, profile, timeZone) };
    case LockSource.WINDOW:
      return { locksAt: fallbackLock(calendarDayIn(start.windowStartsAt, timeZone), profile, timeZone), lockSource: LockSource.WINDOW };
  }
}

/** The profile's fallback lock for a first day (a calendar date as UTC midnight): that many days before, at that time of day in the zone. */
function fallbackLock(firstDay: number, profile: LockProfile, timeZone: string): Date {
  return wallClockInstant(firstDay - profile.fallbackDaysBefore * DAY_MS + profile.fallbackMinuteOfDay * MINUTE_MS, timeZone);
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
 * - a root admin's lock is kept, unless a fed start now gives an earlier one, which wins so nobody
 *   picks after the start (#3080); a date window's fallback never moves it, since the admin set it
 *   where the fallback did not fit;
 * - a weaker candidate never replaces a stronger lock (`LockSourceOrder`), except that a timed lock
 *   outside a day-only start's day gives way to that day's lock: the feed moved the start to
 *   another day, earlier or later, so the timed lock belongs to a start that no longer holds (#3694).
 *   Inside that day the feed only dropped the time, and the timed lock stays;
 * - otherwise the lock follows the start, earlier or later.
 */
export function nextLock(current: LockTime | null, candidate: LockCandidate | null, now: Date): LockTime | null {
  if (current !== null && isLocked(current, now)) return null;
  if (candidate === null) return null;
  if (current === null) return lockOf(candidate);
  if (current.lockSource === LockSource.ADMIN) {
    return isFedLock(candidate) && candidate.locksAt.getTime() < current.locksAt.getTime() ? lockOf(candidate) : null;
  }
  const weaker = LockSourceOrder.orderIndex[candidate.lockSource] < LockSourceOrder.orderIndex[current.lockSource];
  if (weaker && !timedLockOutsideStartDay(current, candidate)) return null;
  const same = candidate.locksAt.getTime() === current.locksAt.getTime() && candidate.lockSource === current.lockSource;
  return same ? null : lockOf(candidate);
}

/** A timed lock that falls outside where a start on a day-only candidate's day would lock (#3694): the start it was worked out from no longer holds. */
function timedLockOutsideStartDay(current: LockTime, candidate: LockCandidate): boolean {
  if (current.lockSource !== LockSource.START_TIME || candidate.startDay === undefined) return false;
  const at = current.locksAt.getTime();
  return at < candidate.startDay.begins.getTime() || at >= candidate.startDay.ends.getTime();
}

/** The lock to store: a candidate without the day it was weighed by. */
export function lockOf(candidate: LockCandidate): LockTime {
  return { locksAt: candidate.locksAt, lockSource: candidate.lockSource };
}

/** A lock worked out from a fed start (its time, or its day only), not from a date window or by hand. */
function isFedLock(lock: LockTime): boolean {
  return lock.lockSource === LockSource.START_TIME || lock.lockSource === LockSource.START_DATE;
}

/**
 * A Game's lock as its slot's lock is worked out from it (#3080): a root admin's Game lock passes up
 * with the source the Game's own kickoff gives (its day only, or its time; its day only with none),
 * so the slot is ADMIN only when the admin set the slot itself, and keeps following its Games.
 */
function slotShareOfGameLock(lock: LockTime, kickoff: { precision: StartPrecision } | null): LockTime {
  if (lock.lockSource !== LockSource.ADMIN) return lock;
  const lockSource = kickoff !== null && kickoff.precision !== StartPrecision.DATE ? LockSource.START_TIME : LockSource.START_DATE;
  return { locksAt: lock.locksAt, lockSource };
}

/**
 * A Game's lock as a candidate for its slot's (#3694): its share (`slotShareOfGameLock`), carrying the
 * day of a kickoff fed as a day only, so a slot's timed lock outside that day gives way as a Game's does.
 */
export function slotCandidateOfGameLock(lock: LockTime, kickoff: { at: Date; precision: StartPrecision } | null, profile: LockProfile, timeZone: string): LockCandidate {
  const share = slotShareOfGameLock(lock, kickoff);
  if (share.lockSource !== LockSource.START_DATE || kickoff === null || kickoff.precision !== StartPrecision.DATE) return share;
  return { ...share, startDay: sameDayLocks(kickoff.at, profile, timeZone) };
}

/** A row a root admin may set a lock on by hand (#3080): a Season slot or a Game, with its lock and the one its start gives. */
export interface AdminLockRow {
  /** Whether it takes a lock at all: a cancelled slot, or a Game cancelled or moved to another, does not. */
  takesLock: boolean;
  lock: LockTime | null;
  /** The lock its start, its Games or its window give now, as if it had none: what a clear returns to. */
  computed: LockTime | null;
}

/** Why a row's lock cannot be set by hand now: each the API error code its refusal sends. */
export const LOCK_ADJUST_REFUSALS = ['CHAMPIONSHIP_YEAR_CLOSED', 'LOCK_NOT_TAKEN', 'LOCK_PASSED'] as const;
export type LockAdjustRefusal = (typeof LOCK_ADJUST_REFUSALS)[number];
/** Why a row's lock cannot be set by hand to a given time: it cannot be set now, or the time is not ahead or is after its start's lock. */
export type LockSetRefusal = LockAdjustRefusal | 'LOCK_NOT_AHEAD' | 'LOCK_AFTER_START';
/** Why a row's hand-set lock cannot be cleared now. */
export const LOCK_CLEAR_REFUSALS = ['CHAMPIONSHIP_YEAR_CLOSED', 'LOCK_NOT_TAKEN', 'LOCK_PASSED', 'LOCK_NOT_SET_BY_ADMIN', 'LOCK_NOT_COMPUTED'] as const;
export type LockClearRefusal = (typeof LOCK_CLEAR_REFUSALS)[number];

/**
 * The one answer to what a root admin may do with a row's lock now (#3080, epic #3074 §2d): set it,
 * and clear the one they set, each with why not. A lock is moved by hand only while it has not
 * passed, on a row that takes one; a clear needs a hand-set lock and a computed one to return to, so
 * a row is never left with no lock. The routes' refusals and Upcoming starts' ADJUST_LOCK read it.
 */
export function adminLockOptions(row: AdminLockRow, now: Date): { adjust: LockAdjustRefusal | null; clear: LockClearRefusal | null } {
  const adjust = adminLockAdjustRefusal(row, now);
  const clear: LockClearRefusal | null = adjust ?? (row.lock?.lockSource !== LockSource.ADMIN ? 'LOCK_NOT_SET_BY_ADMIN' : row.computed === null ? 'LOCK_NOT_COMPUTED' : null);
  return { adjust, clear };
}

/** Why a row's lock cannot be set by hand now, or null when it can: the half of `adminLockOptions` a row's offer of ADJUST_LOCK reads, which needs no computed lock. */
export function adminLockAdjustRefusal(row: Pick<AdminLockRow, 'takesLock' | 'lock'>, now: Date): LockAdjustRefusal | null {
  if (!row.takesLock) return 'LOCK_NOT_TAKEN';
  return row.lock !== null && isLocked(row.lock, now) ? 'LOCK_PASSED' : null;
}

/**
 * Why a row's lock cannot be set by hand to `locksAt`, or null when it can: it must be adjustable,
 * still ahead, and no later than the lock a fed start gives, since that earlier lock wins at the
 * next refresh (`nextLock`), so nobody picks after the start.
 */
export function adminLockSetRefusal(row: AdminLockRow, locksAt: Date, now: Date): LockSetRefusal | null {
  const { adjust } = adminLockOptions(row, now);
  if (adjust !== null) return adjust;
  if (locksAt.getTime() <= now.getTime()) return 'LOCK_NOT_AHEAD';
  const latest = adminLockLatest(row);
  if (latest !== null && locksAt.getTime() > latest.getTime()) return 'LOCK_AFTER_START';
  return null;
}

/** The latest time a row's lock may be set by hand to: the lock its fed start gives, or null when no start is fed (a window, or nothing, dates it). */
export function adminLockLatest(row: Pick<AdminLockRow, 'computed'>): Date | null {
  return row.computed !== null && isFedLock(row.computed) ? row.computed.locksAt : null;
}

/** The earliest of some locks, or null for none: a slot's lock from its Games' (`LockTimeService`). */
export function earliestLock<Lock extends LockTime>(locks: readonly Lock[]): Lock | null {
  return locks.reduce<Lock | null>((earliest, lock) => (earliest === null || lock.locksAt.getTime() < earliest.locksAt.getTime() ? lock : earliest), null);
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

/**
 * Where a contest's window on an event closes (#721): at the first Game of the slots it covers on
 * that event (#2013), as for every contest, or at one Game's kickoff, for a squares contest on that
 * Game (#711). Entries, picks and the tiebreaker close, picks are revealed and the contest goes live
 * at this point.
 */
export const ContestCutoffKind = {
  FIRST_COVERED_GAME: 'FIRST_COVERED_GAME',
  GAME_START: 'GAME_START',
} as const;
export type ContestCutoffKind = (typeof ContestCutoffKind)[keyof typeof ContestCutoffKind];
/**
 * When an engine's picks close, and are revealed (#716): at its event's start (every roster pick,
 * and a bracket filled in before it starts), or at each game's own kickoff (weekly pick'em).
 */
export const PickWindow = {
  UNTIL_EVENT_START: 'UNTIL_EVENT_START',
  UNTIL_MATCH_START: 'UNTIL_MATCH_START',
} as const;
export type PickWindow = (typeof PickWindow)[keyof typeof PickWindow];
