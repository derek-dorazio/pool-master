/**
 * The lengths of time every rule counts in: a second, a minute, an hour and a day, in milliseconds. The one
 * declaration of each, so a time is written `7 * DAY_MS` and no file states the arithmetic again.
 * A unit only: how long something lasts belongs to the thing it is about, as a named value in that
 * thing's own domain file, never here. A day here is 24 hours; a calendar day in a time zone, which
 * a daylight saving change makes longer or shorter, is `dayOnlyDay` (`lock-time.ts`).
 */
export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
