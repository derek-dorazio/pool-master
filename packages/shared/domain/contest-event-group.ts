/**
 * Which group of Create contest's event list an event is in (#3960): the one rule, so nothing
 * else compares an event's dates for the list.
 */
import { ContestEventGroup, ContestOpening } from '@poolmaster/contract';
import { DAY_MS } from './durations';

/**
 * How soon an event that cannot take a contest yet must start to be listed as Coming soon (owner,
 * 2026-12-26: "coming soon means 4 weeks or less"). One value for every league.
 */
export const COMING_SOON_WITHIN_WEEKS = 4;

/** The Coming soon window in days, for comparing start dates. */
const COMING_SOON_WITHIN_DAYS = COMING_SOON_WITHIN_WEEKS * 7;

/**
 * An event's group from the openings of the league's setups on it (`eventOpening`, the event-level
 * rule) and the clock: READY when one of them opens now; COMING_SOON when none does yet, one still
 * waits (NOT_YET), and the event starts within `COMING_SOON_WITHIN_WEEKS`; otherwise null, not
 * listed: an event every setup of which is closed, one no setup of the league is offered on, or
 * one further off.
 */
export function contestEventGroup(openings: readonly ContestOpening[], startDate: Date, now: Date): ContestEventGroup | null {
  if (openings.includes(ContestOpening.OPEN)) return ContestEventGroup.READY;
  const startsWithin = startDate.getTime() - now.getTime() <= COMING_SOON_WITHIN_DAYS * DAY_MS;
  return openings.includes(ContestOpening.NOT_YET) && startsWithin ? ContestEventGroup.COMING_SOON : null;
}

/** When an event further off comes within `COMING_SOON_WITHIN_WEEKS` of its start, and is listed as Coming soon (#4401). */
export function comingSoonFrom(startDate: Date): Date {
  return new Date(startDate.getTime() - COMING_SOON_WITHIN_DAYS * DAY_MS);
}

/**
 * Whether an event is left off the list only for being further off (#3977): no setup opens on it
 * yet, one still waits (NOT_YET), and it starts after `COMING_SOON_WITHIN_WEEKS`. Create contest's
 * empty list names the soonest such event's date.
 */
export function isLaterContestEvent(openings: readonly ContestOpening[], startDate: Date, now: Date): boolean {
  return !openings.includes(ContestOpening.OPEN) && openings.includes(ContestOpening.NOT_YET) && contestEventGroup(openings, startDate, now) === null;
}
