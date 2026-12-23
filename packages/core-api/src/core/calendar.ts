/**
 * Calendar arithmetic on a given date, next to the one Clock (`clock.ts`; #3082, #3155).
 *
 * Nothing here reads the wall clock or works out a season from a date: each function moves a
 * date it is handed by whole months or years, in UTC. That is why this file is the one place
 * in core-api where `poolmaster/no-clock-year-or-league-tables` lets a year be read off a date
 * (eslint.config.js); a season is still the league's Season row, never a year from here.
 */

/**
 * `date` plus whole calendar months, held at the month's last day when the day doesn't exist
 * there (Aug 31 + 6 months is Feb 28), as Postgres adds an interval of months.
 */
export function addCalendarMonths(date: Date, months: number): Date {
  const moved = new Date(date);
  moved.setUTCDate(1);
  moved.setUTCMonth(moved.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(moved.getUTCFullYear(), moved.getUTCMonth() + 1, 0)).getUTCDate();
  moved.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return moved;
}

/**
 * `date` plus whole calendar years, keeping its month, day and time of day, and held at the
 * month's end as `addCalendarMonths` holds it (Feb 29 + 1 year is Feb 28).
 */
export function addCalendarYears(date: Date, years: number): Date {
  return addCalendarMonths(date, 12 * years);
}
