/**
 * The day a scheduled league email counts in: US Eastern time, the zone every overnight email
 * (EMAIL_CONFIG.weeklyDigestHour, 3am by default) goes out in, so it follows daylight saving.
 */

import { DEFAULT_DISPLAY_TIME_ZONE, wallClock, wallClockDate, wallClockInstant } from '@poolmaster/shared/domain';

/** `instant`'s date in US Eastern time, as YYYY-MM-DD. */
export function easternDateOf(instant: Date): string {
  return wallClockDate(instant, DEFAULT_DISPLAY_TIME_ZONE);
}

/** The date after (or, with -1, before) `date`, each as YYYY-MM-DD. */
function dateShifted(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 24 * 60 * 60_000).toISOString().slice(0, 10);
}

/** The day before `date` (YYYY-MM-DD), as YYYY-MM-DD. */
export function dayBefore(date: string): string {
  return dateShifted(date, -1);
}

/** When `date` (YYYY-MM-DD) begins in US Eastern time, and when the next day does. */
export function easternDayBounds(date: string): { from: Date; to: Date } {
  const midnightOf = (day: string) => wallClockInstant(Date.parse(`${day}T00:00:00.000Z`), DEFAULT_DISPLAY_TIME_ZONE);
  return { from: midnightOf(date), to: midnightOf(dateShifted(date, 1)) };
}

/** Today's date in US Eastern time, as YYYY-MM-DD, once `hour` has come there; otherwise null. */
export function easternDayOf(now: Date, hour: number): string | null {
  return wallClock(now, DEFAULT_DISPLAY_TIME_ZONE).hour < hour ? null : easternDateOf(now);
}
