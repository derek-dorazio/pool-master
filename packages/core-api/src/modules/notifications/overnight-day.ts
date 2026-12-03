/**
 * The day a scheduled league email counts in: US Eastern time, the zone every overnight email
 * (EMAIL_CONFIG.weeklyDigestHour, 3am by default) goes out in, so it follows daylight saving.
 */

import { DEFAULT_DISPLAY_TIME_ZONE } from '@poolmaster/shared/domain';

/** US Eastern: the one display default (#2413), not a copy of it. */
const DAY_TIME_ZONE = DEFAULT_DISPLAY_TIME_ZONE;

/** `instant`'s date in US Eastern time, as YYYY-MM-DD. */
export function easternDateOf(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: DAY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

/** Today's date in US Eastern time, as YYYY-MM-DD, once `hour` has come there; otherwise null. */
export function easternDayOf(now: Date, hour: number): string | null {
  const easternHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: DAY_TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(now));
  return easternHour < hour ? null : easternDateOf(now);
}
