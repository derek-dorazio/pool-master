/**
 * Lock times (#3077, epic #3074): the one rule for when entries and picks close, apart from the
 * feed's start. `lockTimeOf` works a lock out of a start; `nextLock` says whether a stored lock
 * moves; `isLocked` is what every reader asks.
 */
import { expect } from '@jest/globals';
import { DAY_ONLY_BAND_MS, dayOnlyDay, earliestLock, isLocked, LockSource, lockStartOf, lockTimeOf, nextLock, lockOf, slotCandidateOfGameLock, StartPrecision, type LockProfile, type LockTime } from '@poolmaster/shared/domain';

const STANDARD: LockProfile = { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 };
const EARLY_START: LockProfile = { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 0 };
const NEW_YORK = 'America/New_York';

const at = (iso: string) => new Date(iso);
const timed = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.START_TIME });
const window = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.WINDOW });
const admin = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.ADMIN });

describe('lockTimeOf', () => {
  it('locks a timed start the profile\'s lead before it: an 8:15 PM ET kickoff locks at 8:10 PM ET', () => {
    expect(lockTimeOf({ kind: LockSource.START_TIME, startsAt: at('2027-10-08T00:15:00Z') }, STANDARD, NEW_YORK))
      .toEqual(timed('2027-10-08T00:10:00Z'));
  });

  it('locks a slot dated only by its window at noon in the sport league\'s zone on the window\'s first day, not noon UTC', () => {
    expect(lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: at('2027-12-19T05:00:00Z') }, STANDARD, NEW_YORK))
      .toEqual(window('2027-12-19T17:00:00Z'));
  });

  it('locks an early-start league\'s window at the midnight going into its first day in the league\'s zone (a Thursday golf event locks Wednesday at midnight)', () => {
    expect(lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: at('2027-04-08T12:00:00Z') }, EARLY_START, NEW_YORK))
      .toEqual(window('2027-04-08T04:00:00Z'));
  });

  it('reads the window\'s first day on the league\'s calendar, so a window starting late evening ET locks on that ET day', () => {
    expect(lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: at('2027-12-20T02:00:00Z') }, STANDARD, NEW_YORK))
      .toEqual(window('2027-12-19T17:00:00Z'));
  });

  it('counts the fallback days back on the league\'s calendar and keeps noon local on a daylight saving day', () => {
    // 2027-03-14 is the spring-forward day in New York: noon there is 16:00 UTC.
    expect(lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: at('2027-03-15T16:00:00Z') }, { ...STANDARD, fallbackDaysBefore: 1 }, NEW_YORK))
      .toEqual(window('2027-03-14T16:00:00Z'));
  });
});

describe('lockStartOf', () => {
  it('reads a start fed with its time as a timed start, and one fed as a day only as that day (#3068)', () => {
    expect(lockStartOf({ at: at('2027-10-08T00:15:00Z'), precision: StartPrecision.DATE_TIME })).toEqual({ kind: LockSource.START_TIME, startsAt: at('2027-10-08T00:15:00Z') });
    expect(lockStartOf({ at: at('2027-04-08T00:00:00Z'), precision: StartPrecision.DATE })).toEqual({ kind: LockSource.START_DATE, startsOn: at('2027-04-08T00:00:00Z') });
  });

  it('locks a golf round fed as Thursday only at the midnight going into Thursday in New York, not at midnight UTC (8 PM Wednesday ET)', () => {
    const thursday = lockStartOf({ at: at('2027-04-08T00:00:00Z'), precision: StartPrecision.DATE });
    expect(lockTimeOf(thursday, EARLY_START, NEW_YORK)).toEqual({ locksAt: at('2027-04-08T04:00:00Z'), lockSource: LockSource.START_DATE, startDay: { begins: at('2027-04-08T03:55:00Z'), ends: at('2027-04-09T03:55:00Z') } });
  });

  it('counts a day-only start\'s fallback days back from the day as fed, at the profile\'s time of day in the league\'s zone', () => {
    const saturday = lockStartOf({ at: at('2027-12-18T00:00:00Z'), precision: StartPrecision.DATE });
    expect(lockTimeOf(saturday, { ...STANDARD, fallbackDaysBefore: 1 }, NEW_YORK)).toEqual({ locksAt: at('2027-12-17T17:00:00Z'), lockSource: LockSource.START_DATE, startDay: { begins: at('2027-12-18T04:55:00Z'), ends: at('2027-12-19T04:55:00Z') } });
  });
});

describe('isLocked', () => {
  it('is locked at and after the lock, and not before it', () => {
    expect(isLocked({ locksAt: at('2027-10-08T00:10:00Z') }, at('2027-10-08T00:09:59Z'))).toBe(false);
    expect(isLocked({ locksAt: at('2027-10-08T00:10:00Z') }, at('2027-10-08T00:10:00Z'))).toBe(true);
  });

  it('is never locked with no lock yet', () => {
    expect(isLocked({ locksAt: null }, at('2099-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('nextLock', () => {
  const now = at('2027-10-07T12:00:00Z');

  it('sets a first lock from the start', () => {
    expect(nextLock(null, timed('2027-10-08T00:10:00Z'), now)).toEqual(timed('2027-10-08T00:10:00Z'));
  });

  it('follows a start moved earlier while the lock is still ahead', () => {
    expect(nextLock(timed('2027-10-08T00:10:00Z'), timed('2027-10-07T20:55:00Z'), now)).toEqual(timed('2027-10-07T20:55:00Z'));
  });

  it('follows a start moved later while the lock is still ahead, giving members the extra time', () => {
    expect(nextLock(timed('2027-10-08T00:10:00Z'), timed('2027-10-09T00:10:00Z'), now)).toEqual(timed('2027-10-09T00:10:00Z'));
  });

  it('[late-data] never rewrites a lock that has passed, so a game postponed or moved after its lock stays locked', () => {
    expect(nextLock(timed('2027-10-07T11:55:00Z'), timed('2027-10-10T00:10:00Z'), now)).toBeNull();
    expect(nextLock(timed('2027-10-07T12:00:00Z'), timed('2027-10-06T00:10:00Z'), now)).toBeNull();
  });

  it('[late-data] keeps the last lock when the start goes missing, so a lock is never cleared', () => {
    expect(nextLock(timed('2027-10-08T00:10:00Z'), null, now)).toBeNull();
  });

  it('never replaces a timed lock with a window\'s fallback, and replaces a window\'s fallback with a timed lock', () => {
    expect(nextLock(timed('2027-10-08T00:10:00Z'), window('2027-10-07T16:00:00Z'), now)).toBeNull();
    expect(nextLock(window('2027-10-07T16:00:00Z'), timed('2027-10-08T00:10:00Z'), now)).toEqual(timed('2027-10-08T00:10:00Z'));
  });

  it('keeps a root admin\'s lock against a later start, and lets an earlier start win so nobody picks after it', () => {
    expect(nextLock(admin('2027-10-07T16:00:00Z'), timed('2027-10-08T00:10:00Z'), now)).toBeNull();
    expect(nextLock(admin('2027-10-08T00:10:00Z'), timed('2027-10-07T20:55:00Z'), now)).toEqual(timed('2027-10-07T20:55:00Z'));
  });

  it('keeps a root admin\'s lock against an earlier date window fallback: the admin set it where the fallback did not fit (#3080)', () => {
    expect(nextLock(admin('2027-10-08T11:00:00Z'), window('2027-10-07T16:00:00Z'), now)).toBeNull();
  });

  it('lets an earlier day-only start win over a root admin\'s lock, as a timed one does (#3080)', () => {
    const dayOnly: LockTime = { locksAt: at('2027-10-07T16:00:00Z'), lockSource: LockSource.START_DATE };
    expect(nextLock(admin('2027-10-08T00:10:00Z'), dayOnly, now)).toEqual(dayOnly);
  });

  it('moves a timed lock to the day-only start\'s lock when the feed moves the start to an earlier day, so entries close before play can begin', () => {
    // Timed for Saturday 7:55 PM ET; the feed now states Friday only, which locks Friday at noon ET.
    const fridayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-08T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(nextLock(timed('2027-10-09T23:55:00Z'), fridayOnly, now)).toEqual({ locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE });
  });

  it('moves a timed lock to the day-only start\'s lock when the feed moves the start to a later day, so entries stay open for the new day (#3694)', () => {
    // Timed for Friday 7:55 PM ET; the feed now states Sunday only, which locks Sunday at noon ET.
    const sundayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-10T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(nextLock(timed('2027-10-08T23:55:00Z'), sundayOnly, now)).toEqual({ locksAt: at('2027-10-10T16:00:00Z'), lockSource: LockSource.START_DATE });
  });

  it('keeps a timed lock when the feed states the same start\'s day only, dropping its time: the time is missing, not moved (#3694)', () => {
    // Timed for Friday 7:55 PM ET; the feed now states Friday only.
    const fridayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-08T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(nextLock(timed('2027-10-08T23:55:00Z'), fridayOnly, now)).toBeNull();
  });

  it('keeps the timed lock of a start just after local midnight when the feed states that day only: its lock falls the evening before, still the same start', () => {
    // Timed for Friday 12:03 AM ET, locking Thursday 11:58 PM ET; the feed now states Friday only.
    const fridayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-08T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(nextLock(timed('2027-10-08T03:58:00Z'), fridayOnly, now)).toBeNull();
  });

  it('[late-data] never reopens a timed lock that has passed when the feed moves the start to a later day only (#3694)', () => {
    const sundayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-10T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(nextLock(timed('2027-10-07T11:55:00Z'), sundayOnly, now)).toBeNull();
  });

  it('keeps a root admin\'s lock when a day-only start moves to a later day: only an earlier fed lock wins over it (#3080, #3694)', () => {
    const sundayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-10T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(nextLock(admin('2027-10-08T23:55:00Z'), sundayOnly, now)).toBeNull();
  });

  it('stores the moved lock without the day it was weighed by', () => {
    const fridayOnly = lockTimeOf(lockStartOf({ at: at('2027-10-08T00:00:00Z'), precision: StartPrecision.DATE }), STANDARD, NEW_YORK);
    expect(Object.keys(nextLock(timed('2027-10-09T23:55:00Z'), fridayOnly, now) ?? {}).sort()).toEqual(['lockSource', 'locksAt']);
  });

  it('writes nothing when the lock is already the start\'s', () => {
    expect(nextLock(timed('2027-10-08T00:10:00Z'), timed('2027-10-08T00:10:00Z'), now)).toBeNull();
  });
});

describe('earliestLock', () => {
  it('takes the earliest of a slot\'s Game locks, with its source, and none from none', () => {
    expect(earliestLock([timed('2027-10-08T00:10:00Z'), admin('2027-10-07T23:00:00Z'), timed('2027-10-10T17:00:00Z')])).toEqual(admin('2027-10-07T23:00:00Z'));
    expect(earliestLock([])).toBeNull();
  });
});

describe('slotCandidateOfGameLock: a Game\'s lock as its slot\'s lock is worked out from it', () => {
  const kickoff = (iso: string, precision: StartPrecision) => ({ at: at(iso), precision });

  it('passes a root admin\'s Game lock up to its slot with the source the Game\'s kickoff gives, so the slot is never ADMIN from its Games (#3080)', () => {
    expect(slotCandidateOfGameLock(admin('2027-10-07T23:00:00Z'), kickoff('2027-10-07T23:05:00Z', StartPrecision.DATE_TIME), STANDARD, NEW_YORK)).toEqual(timed('2027-10-07T23:00:00Z'));
    expect(lockOf(slotCandidateOfGameLock(admin('2027-10-07T23:00:00Z'), kickoff('2027-10-08T00:00:00Z', StartPrecision.DATE), STANDARD, NEW_YORK))).toEqual({ locksAt: at('2027-10-07T23:00:00Z'), lockSource: LockSource.START_DATE });
    expect(slotCandidateOfGameLock(admin('2027-10-07T23:00:00Z'), null, STANDARD, NEW_YORK)).toEqual({ locksAt: at('2027-10-07T23:00:00Z'), lockSource: LockSource.START_DATE });
  });

  it('passes a computed Game lock up as it is', () => {
    expect(slotCandidateOfGameLock(timed('2027-10-08T00:10:00Z'), kickoff('2027-10-08T00:15:00Z', StartPrecision.DATE_TIME), STANDARD, NEW_YORK)).toEqual(timed('2027-10-08T00:10:00Z'));
  });
});

describe('slotCandidateOfGameLock: the day of a day-only kickoff', () => {
  it('carries the day of a Game kicking off on a day only, in the league\'s zone, so its slot\'s timed lock outside that day gives way (#3694)', () => {
    const dayOnlyLock: LockTime = { locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE };
    const candidate = slotCandidateOfGameLock(dayOnlyLock, { at: at('2027-10-08T00:00:00Z'), precision: StartPrecision.DATE }, STANDARD, NEW_YORK);
    expect(candidate.startDay).toEqual({ begins: at('2027-10-08T03:55:00Z'), ends: at('2027-10-09T03:55:00Z') });
    expect(nextLock(timed('2027-10-09T23:55:00Z'), candidate, at('2027-10-07T12:00:00Z'))).toEqual(dayOnlyLock);
  });

  it('carries no day for a timed kickoff', () => {
    expect(slotCandidateOfGameLock(timed('2027-10-08T00:10:00Z'), { at: at('2027-10-08T00:15:00Z'), precision: StartPrecision.DATE_TIME }, STANDARD, NEW_YORK)).toEqual(timed('2027-10-08T00:10:00Z'));
  });
});

describe('dayOnlyDay', () => {
  it('reads a day-only start (stored at 00:00 UTC of its day) as that calendar day in the league\'s time zone: from its local midnight to the next', () => {
    expect(dayOnlyDay(new Date('2027-01-14T00:00:00Z'), 'America/New_York')).toEqual({ begins: new Date('2027-01-14T05:00:00Z'), ends: new Date('2027-01-15T05:00:00Z'), anywhere: { begins: new Date('2027-01-13T10:00:00Z'), ends: new Date('2027-01-15T12:00:00Z') } });
    expect(dayOnlyDay(new Date('2027-01-14T00:00:00Z'), 'Australia/Sydney')).toEqual({ begins: new Date('2027-01-13T13:00:00Z'), ends: new Date('2027-01-14T13:00:00Z'), anywhere: { begins: new Date('2027-01-13T10:00:00Z'), ends: new Date('2027-01-15T12:00:00Z') } });
    expect(dayOnlyDay(new Date('2027-01-14T00:00:00Z'), 'UTC')).toEqual({ begins: new Date('2027-01-14T00:00:00Z'), ends: new Date('2027-01-15T00:00:00Z'), anywhere: { begins: new Date('2027-01-13T10:00:00Z'), ends: new Date('2027-01-15T12:00:00Z') } });
  });

  it('reads the same calendar date in any zone (#2781): from its midnight at UTC+14 to its end at UTC-12, whatever the league\'s zone', () => {
    expect(dayOnlyDay(new Date('2027-01-14T00:00:00Z'), 'America/New_York').anywhere).toEqual({ begins: new Date('2027-01-13T10:00:00Z'), ends: new Date('2027-01-15T12:00:00Z') });
  });

  it('gives a day that changes its clock its real length: 23 hours on the spring-forward day', () => {
    const day = dayOnlyDay(new Date('2027-03-14T00:00:00Z'), 'America/New_York');
    expect(day.ends.getTime() - day.begins.getTime()).toBe(23 * 60 * 60 * 1000);
  });

  it('keeps every zone\'s day within the band the database reads take around the stored day', () => {
    const stored = new Date('2027-01-14T00:00:00Z');
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Etc/GMT+12', 'Asia/Kolkata']) {
      const day = dayOnlyDay(stored, zone);
      expect(Math.abs(day.begins.getTime() - stored.getTime())).toBeLessThanOrEqual(DAY_ONLY_BAND_MS);
      expect(Math.abs(day.ends.getTime() - stored.getTime() - 24 * 60 * 60 * 1000)).toBeLessThanOrEqual(DAY_ONLY_BAND_MS);
    }
  });
});
