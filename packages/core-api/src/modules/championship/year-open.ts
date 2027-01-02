/**
 * The one refusal of a change to a championship year that is over (#4017): from the moment the year
 * check moves the year to CLOSING, nothing changes its Seasons, slots, events or results
 * (`FROZEN_CHAMPIONSHIP_YEAR_STATUSES`, read by `ChampionshipYearRepository.isFrozen`). Every root admin
 * write to one of them asks here first, in the unit of work that would write.
 */
import { EventChangeRefusal } from '@poolmaster/contract';
import type { ChampionshipYearPlace, ChampionshipYearRepository } from '@poolmaster/shared/db';
import { CodedError } from '@poolmaster/shared/domain';

/** The one read of whether a Season's, a slot's or an event's championship year takes no change any more. */
export type ChampionshipYearFrozenRead = Pick<ChampionshipYearRepository, 'isFrozen'>;

/**
 * The 409 CHAMPIONSHIP_YEAR_CLOSED refusal, for the callers that learn of the closed year from a
 * lock or a check of their own. `what` names the row the write would have changed.
 */
export function yearClosedRefusal(what: string): CodedError<'CHAMPIONSHIP_YEAR_CLOSED'> {
  return new CodedError('CHAMPIONSHIP_YEAR_CLOSED', `The championship year of ${what} is closing or settled: nothing in it is changed any more.`);
}

/** The place by its kind and id, for the refusal's message. */
function placeNameOf(place: ChampionshipYearPlace): string {
  if ('sportEventId' in place) return `sport event ${place.sportEventId}`;
  if ('seasonSlotId' in place) return `Season slot ${place.seasonSlotId}`;
  return `Season ${place.sportLeagueSeasonId}`;
}

/**
 * Why a place takes no change at all now, from its one fact `isFrozen`: the reason `requireYearOpen`
 * refuses with and a read of an event answers (#4053). Null where its championship year stops nothing.
 */
export function yearChangeRefusalOf(isFrozen: boolean): EventChangeRefusal | null {
  return isFrozen ? EventChangeRefusal.CHAMPIONSHIP_YEAR_CLOSED : null;
}

/**
 * Refuses a root admin's write to a Season, a Season slot or an event whose championship year is
 * over: 409 CHAMPIONSHIP_YEAR_CLOSED. Called after the write's own lock, where it takes one, and
 * before it writes anything. A place that does not exist passes: the write answers that itself.
 * Don't use for: a feed's write, which leaves the year's rows and says so on its run, or an entry of
 * an overridable fact, which `AdminOverrideEntries.lockFor` refuses with its lock.
 */
export async function requireYearOpen(years: ChampionshipYearFrozenRead, place: ChampionshipYearPlace): Promise<void> {
  if (yearChangeRefusalOf(await years.isFrozen(place)) !== null) throw yearClosedRefusal(placeNameOf(place));
}

/** What the API description of each route that asks `requireYearOpen`, or an entry's lock, says of the refusal. */
export const YEAR_CLOSED_REFUSAL = '409 CHAMPIONSHIP_YEAR_CLOSED once the championship year it belongs to is closing or settled: nothing in that year is changed any more (#4017).';
