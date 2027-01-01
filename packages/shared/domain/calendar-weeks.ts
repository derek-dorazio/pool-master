/**
 * The one global calendar-week rule (#2142, slice 26.4): how a competition whose slots map by
 * CALENDAR_WEEK dates its weeks. Week 1 is the Monday-to-Sunday week, in the sport league's time
 * zone, that holds the competition's first game (`SportLeagueSeasonCompetition.firstGameAt`, fed).
 * Week k starts k - 1 weeks of the calendar later, at local midnight on a Monday, so a week across a
 * daylight saving change is an hour shorter or longer than seven days. Nothing stores these dates:
 * every reader computes them here.
 */
import { DAY_MS } from './durations';

/**
 * How many weeks from a Season's start a competition's first game is looked for, one provider
 * request a week. A first game later than this is never found, and the competition's weeks stay
 * undated with a FIRST_GAME_NOT_FOUND warning. Every calendar-week league's opening night falls
 * within weeks of the span start its Season migration sets.
 */
export const FIRST_GAME_READ_WEEKS = 8;

/** A calendar week: its number, and its instants from local midnight on its Monday (inclusive) to the next Monday's (exclusive). */
export interface CalendarWeek {
  /**
   * The week's number: the slot definition's `weekNumber`, which the week was computed from and
   * which readers take from here, never from the definition beside it.
   */
  weekNumber: number;
  startsAt: Date;
  endsAt: Date;
}

/** A wall clock's reading: its date (month 1-12) and its 24-hour time. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * The wall-clock date and time an instant shows in a time zone: the one place the API and the shared
 * rules read a zone's clock (#2638).
 */
export function wallClock(instant: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((one) => one.type === type)?.value);
  return { year: part('year'), month: part('month'), day: part('day'), hour: part('hour'), minute: part('minute'), second: part('second') };
}

/**
 * The calendar day an instant falls on in a time zone, as the UTC midnight of that day (#2032): two
 * instants on the same local day give the same value.
 */
export function calendarDayIn(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  return Date.UTC(wall.year, wall.month - 1, wall.day);
}

/** The date an instant shows in a time zone, as YYYY-MM-DD. */
export function wallClockDate(instant: Date, timeZone: string): string {
  const wall = wallClock(instant, timeZone);
  return `${String(wall.year).padStart(4, '0')}-${String(wall.month).padStart(2, '0')}-${String(wall.day).padStart(2, '0')}`;
}

/** How far the zone's wall clock is ahead of UTC at an instant, in milliseconds. */
function offsetAt(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The instant a time zone's wall clock reads a given date and time, the reading given as the UTC
 * instant with the same fields (`Date.UTC(year, month, day, hour, minute)`). Two passes settle the
 * offset, including on a day whose offset changes (a daylight saving day).
 */
export function wallClockInstant(wallAsUtc: number, timeZone: string): Date {
  const first = wallAsUtc - offsetAt(new Date(wallAsUtc), timeZone);
  return new Date(wallAsUtc - offsetAt(new Date(first), timeZone));
}

/** The instant of local midnight on a calendar date (given as a UTC date's year, month and day) in a time zone. */
function localMidnight(calendarDate: number, timeZone: string): Date {
  return wallClockInstant(calendarDate, timeZone);
}

/** The calendar date (as a UTC midnight) of the Monday on or before the date an instant shows in a time zone. */
function mondayOf(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  const date = Date.UTC(wall.year, wall.month - 1, wall.day);
  // getUTCDay: Sunday 0 ... Saturday 6; days back to Monday.
  const back = (new Date(date).getUTCDay() + 6) % 7;
  return date - back * DAY_MS;
}

/**
 * Week `weekNumber` (1 or later) of a competition whose first game starts at `firstGameAt`, in the
 * league's `timeZone`: Week 1 is the Monday-to-Sunday week holding that game.
 */
export function calendarWeek(firstGameAt: Date, timeZone: string, weekNumber: number): CalendarWeek {
  if (!Number.isInteger(weekNumber) || weekNumber < 1) throw new RangeError(`A calendar week number starts at 1, not ${String(weekNumber)}.`);
  const monday = mondayOf(firstGameAt, timeZone) + (weekNumber - 1) * 7 * DAY_MS;
  return { weekNumber, startsAt: localMidnight(monday, timeZone), endsAt: localMidnight(monday + 7 * DAY_MS, timeZone) };
}
