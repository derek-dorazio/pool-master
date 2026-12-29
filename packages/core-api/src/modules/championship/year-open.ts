/**
 * The one refusal of a change to a championship year that is over (#4017): from the moment the year
 * check moves the year to CLOSING, nothing changes its Seasons, slots, events or results
 * (`FROZEN_CHAMPIONSHIP_YEAR_STATUSES`, read by `ChampionshipYearRepository.isFrozen`). Every root admin
 * write to one of them asks here first, in the unit of work that would write.
 */
import type { ChampionshipYearPlace, ChampionshipYearRepository } from '@poolmaster/shared/db';

/** The one read of whether a Season's, a slot's or an event's championship year takes no change any more. */
export type ChampionshipYearFrozenRead = Pick<ChampionshipYearRepository, 'isFrozen'>;

/** 409 CHAMPIONSHIP_YEAR_CLOSED: the place's championship year takes no change any more. */
export class ChampionshipYearClosedError extends Error {
  readonly code = 'CHAMPIONSHIP_YEAR_CLOSED';
  readonly statusCode = 409;

  /** `what` names the row the write would have changed. */
  constructor(what: string) {
    super(`The championship year of ${what} is closing or settled: nothing in it is changed any more.`);
    this.name = 'ChampionshipYearClosedError';
  }
}

/** The place by its kind and id, for the refusal's message. */
function placeNameOf(place: ChampionshipYearPlace): string {
  if ('sportEventId' in place) return `sport event ${place.sportEventId}`;
  if ('seasonSlotId' in place) return `Season slot ${place.seasonSlotId}`;
  return `Season ${place.sportLeagueSeasonId}`;
}

/**
 * Refuses a root admin's write to a Season, a Season slot or an event whose championship year is
 * over: 409 CHAMPIONSHIP_YEAR_CLOSED. Called after the write's own lock, where it takes one, and
 * before it writes anything. A place that does not exist passes: the write answers that itself.
 * Don't use for: a feed's write, which leaves the year's rows and says so on its run, or an entry of
 * an overridable fact, which `AdminOverrideEntries.lockFor` refuses with its lock.
 */
export async function requireYearOpen(years: ChampionshipYearFrozenRead, place: ChampionshipYearPlace): Promise<void> {
  if (await years.isFrozen(place)) throw new ChampionshipYearClosedError(placeNameOf(place));
}

/** What the API description of each route that asks `requireYearOpen`, or an entry's lock, says of the refusal. */
export const YEAR_CLOSED_REFUSAL = '409 CHAMPIONSHIP_YEAR_CLOSED once the championship year it belongs to is closing or settled: nothing in that year is changed any more (#4017).';
