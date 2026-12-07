/**
 * The day a scheduled league email counts in: US Eastern time, the zone every overnight email
 * (EMAIL_CONFIG.weeklyDigestHour, 3am by default) goes out in, so it follows daylight saving.
 */

import { DEFAULT_DISPLAY_TIME_ZONE, wallClock, wallClockDate } from '@poolmaster/shared/domain';

/** `instant`'s date in US Eastern time, as YYYY-MM-DD. */
export function easternDateOf(instant: Date): string {
  return wallClockDate(instant, DEFAULT_DISPLAY_TIME_ZONE);
}

/** Today's date in US Eastern time, as YYYY-MM-DD, once `hour` has come there; otherwise null. */
export function easternDayOf(now: Date, hour: number): string | null {
  return wallClock(now, DEFAULT_DISPLAY_TIME_ZONE).hour < hour ? null : easternDateOf(now);
}
