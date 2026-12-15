/**
 * How an event's games are picked out of its league's at a provider (#2182, #3282): the one
 * decision every provider adapter makes from the event's feed scope, so two adapters never pick
 * differently. An adapter says which picks its league can make; the scope says which applies.
 */
import type { ProviderDateSpan, ProviderEventScope, ProviderPlace, ProviderSeasonType } from '@poolmaster/shared/domain';

/** Which picks a league's reads can make; an adapter answers from what it reads the league by. */
export interface EventReadCapabilities {
  /** It can read a Season's regular-season games by calendar week. */
  weeks: boolean;
  /** It can read a Season's games by the places its slots name. */
  slotPlaces: boolean;
  /** It can read a whole Season as one event. */
  season: boolean;
}

/** The pick that applies to an event: by what its games are read. */
export type EventReadSelection =
  /** A rating window's week event (26.4d): the regular-season games starting in its calendar weeks. */
  | { by: 'WEEKS'; providerSeasonId: string; weeks: readonly ProviderDateSpan[] }
  /** The games in its Season slots' places, with those no place names starting in `span` (#2241). */
  | { by: 'SLOT_PLACES'; providerSeasonId: string; places: readonly ProviderPlace[]; seasonTypes: readonly ProviderSeasonType[]; span: ProviderDateSpan | null }
  /** The whole Season as one event (10h.2d); slots placed by date window are read by their span (#2155). */
  | { by: 'SEASON'; providerSeasonId: string; seasonTypes: readonly ProviderSeasonType[]; dateWindow: ProviderEventScope['dateWindow'] }
  /** The provider's own id for the event names it whole. */
  | { by: 'OWN_ID' };

/**
 * The pick for an event with this scope at a league with these capabilities: by its calendar weeks
 * for a week event (weeks alone, which no place names); by its slots' places where it has them; by
 * its Season where the league reads one as an event; otherwise by the provider's own id.
 */
export function eventReadSelectionOf(scope: ProviderEventScope, can: EventReadCapabilities): EventReadSelection {
  const { providerSeasonId } = scope;
  if (providerSeasonId !== null && scope.weeks.length > 0 && scope.slotPlaces.length === 0 && can.weeks) {
    return { by: 'WEEKS', providerSeasonId, weeks: scope.weeks.map(({ week }) => week) };
  }
  if (providerSeasonId !== null && scope.slotPlaces.length > 0 && can.slotPlaces) {
    return { by: 'SLOT_PLACES', providerSeasonId, places: scope.slotPlaces.map((slot) => slot.place), seasonTypes: scope.seasonTypes, span: scope.dateWindow?.span ?? null };
  }
  if (providerSeasonId !== null && can.season) return { by: 'SEASON', providerSeasonId, seasonTypes: scope.seasonTypes, dateWindow: scope.dateWindow };
  return { by: 'OWN_ID' };
}
