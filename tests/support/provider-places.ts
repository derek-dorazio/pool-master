/**
 * Provider places for tests (#2442): a season type with the vendor's week or round in it, or a
 * vendor id, typed as the slot mappings and the adapter name them.
 */
import { ProviderSeasonType, seasonPlace, SlotProviderMatchType, type ProviderPlace } from '@poolmaster/shared/domain';

/** A regular-season week or round; none for a daily-schedule league's game, which names no week. */
export const reg = (place: number | null = null): ProviderPlace => seasonPlace(ProviderSeasonType.REGULAR_SEASON, place);
/** A postseason week or round; none for a postseason game that names no round. */
export const post = (place: number | null = null): ProviderPlace => seasonPlace(ProviderSeasonType.POSTSEASON, place);
/** The play-in, placed by its season type alone. */
export const playIn = (): ProviderPlace => seasonPlace(ProviderSeasonType.PLAY_IN);
/** A vendor id (a tournament's). */
export const vendor = (code: string): Extract<ProviderPlace, { matchType: typeof SlotProviderMatchType.PROVIDER_CODE }> => ({ matchType: SlotProviderMatchType.PROVIDER_CODE, code });

/**
 * The season types a BALLDONTLIE league's slot mappings name, as the migrations seed them (#2442):
 * what a read of its games asks for. A league placed by name or window names none.
 */
export function mappedSeasonTypes(providerLeagueCode: string): ProviderSeasonType[] {
  switch (providerLeagueCode) {
    case 'nfl': return [ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.POSTSEASON];
    case 'epl': return [ProviderSeasonType.REGULAR_SEASON];
    case 'nba': return [ProviderSeasonType.PLAY_IN, ProviderSeasonType.POSTSEASON];
    case 'mlb': case 'nhl': case 'wnba': case 'worldcup': case 'ncaab': case 'ncaaw': return [ProviderSeasonType.POSTSEASON];
    default: return [];
  }
}
