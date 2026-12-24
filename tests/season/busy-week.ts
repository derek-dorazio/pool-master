const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** How far back the busy week's day is: in a calendar week that has ended, after the run's Season starts (#3265, #3278). */
export const BUSY_WEEK_DAYS_AGO = 10;

/**
 * The busy week's games' kickoffs, `count` of them an hour apart from midday UTC, `BUSY_WEEK_DAYS_AGO`
 * days before `now`. Midday UTC and the hours after it are one calendar date in every zone from
 * UTC-11 to UTC+9, so the games stay in one calendar week of the league's time zone whatever time
 * of day the run starts: dated from `now` itself, a run late on a Sunday in the league's time zone
 * put the last game in the next week, and the events sync rightly made two week events.
 */
export function busyWeekKickoffs(now: Date, count: number): Date[] {
  const day = new Date(now.getTime() - BUSY_WEEK_DAYS_AGO * DAY_MS);
  const midday = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12);
  return Array.from({ length: count }, (_, index) => new Date(midday + index * HOUR_MS));
}
