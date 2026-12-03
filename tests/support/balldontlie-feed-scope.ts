import { EventGrouping, type ProviderEventScope } from '@poolmaster/shared/domain';

/**
 * The feed scope a sync of an event hands the BALLDONTLIE adapter (#2182): the league's code, its
 * Season's provider id and the provider codes of the event's slots. A whole Season's slate has no
 * codes; a tournament or Grand Prix weekend is read by its own id under its league, with no Season.
 */
export function feedScope(providerLeagueCode: string, providerSeasonId: string | null, codes: readonly string[] = [], eventGrouping: EventGrouping = EventGrouping.ONE_EVENT): ProviderEventScope {
  return { providerLeagueCode, providerSeasonId, slotCodes: codes.map((code) => ({ seasonSlotId: `slot-${code}`, code })), eventGrouping };
}
