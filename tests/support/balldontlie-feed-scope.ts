import { EventGrouping, type ProviderEventScope, type ProviderPlace } from '@poolmaster/shared/domain';
import { balldontlieLeague } from './balldontlie-provider-rows';
import { mappedSeasonTypes } from './provider-places';

/**
 * The feed scope a sync of an event hands the BALLDONTLIE adapter (#2182): the league's row with its provider's (#3383), its
 * Season's provider id, the places of the event's slots and the season types the league's slot
 * mappings name (#2442), the span of its date-window slots (#2155), and its calendar-week slots' weeks (26.4d). A whole Season's slate has no places; a tournament or Grand Prix weekend is
 * read by its own id under its league, with no Season.
 */
export function feedScope(
  providerLeagueCode: string,
  providerSeasonId: string | null,
  places: readonly ProviderPlace[] = [],
  eventGrouping: EventGrouping = EventGrouping.ONE_EVENT,
  dateWindow: ProviderEventScope['dateWindow'] = null,
  weeks: ProviderEventScope['weeks'] = [],
  windows: ProviderEventScope['windows'] = [],
): ProviderEventScope {
  return {
    providerLeague: balldontlieLeague(providerLeagueCode),
    providerSeasonId,
    slotPlaces: places.map((place, index) => ({ seasonSlotId: `slot-${String(index)}`, place })),
    seasonTypes: mappedSeasonTypes(providerLeagueCode),
    eventGrouping,
    dateWindow,
    gameExternalIds: [],
    weeks,
    windows,
  };
}
