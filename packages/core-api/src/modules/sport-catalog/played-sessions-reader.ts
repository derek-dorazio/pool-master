/**
 * Which sessions of a race weekend a league plays as Rounds (#2045, #3290). The session types a
 * league's provider mapping names are the sport catalog's; whether its provider's documents name our
 * own keys, and so list only sessions we play, is the provider data's. This joins them.
 */

import type { MappingSessionTypes, ProviderSettingsRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { NO_PLAYED_SESSIONS, playedSessionsOf, type PlayedSessions } from '@poolmaster/shared/domain';

/** What the events sync and the race results read. */
export type PlayedSessionsReads = Pick<PlayedSessionsReader, 'ofMapping' | 'ofScoresSync'>;

export interface PlayedSessionsReaderDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findSessionTypes' | 'findScoresSessionTypes'>;
  providers: Pick<ProviderSettingsRepository, 'findProvidersOfLeagues'>;
}

export class PlayedSessionsReader {
  constructor(private readonly deps: PlayedSessionsReaderDeps) {}

  /**
   * The sessions one provider mapping plays (`playedSessionsOf`): every one at a provider that names
   * our own keys, otherwise those its session type rows name; none for no such mapping. Two reads.
   * Called by: the events sync (`SportEventService`), which holds the mapping it syncs by.
   * Don't use for: a league's results (`ofScoresSync`).
   */
  async ofMapping(sportLeagueProviderMappingId: string): Promise<PlayedSessions> {
    return this.playedOf(await this.deps.seasons.findSessionTypes(sportLeagueProviderMappingId));
  }

  /**
   * The same, at the mapping the league's scores sync reads (#3288); none when its scores are not
   * synced. Two reads. Called by: `RaceResultService`, for the league of the event it scores.
   * Don't use for: a sync that holds its mapping (`ofMapping`).
   */
  async ofScoresSync(sportLeagueId: string): Promise<PlayedSessions> {
    return this.playedOf(await this.deps.seasons.findScoresSessionTypes(sportLeagueId));
  }

  private async playedOf(mapping: MappingSessionTypes | null): Promise<PlayedSessions> {
    if (mapping === null) return NO_PLAYED_SESSIONS;
    const provider = (await this.deps.providers.findProvidersOfLeagues([mapping.providerLeagueId])).get(mapping.providerLeagueId);
    if (provider === undefined) throw new Error(`No provider league ${mapping.providerLeagueId}, which a league's mapping names`);
    return playedSessionsOf({ namesOurKeys: provider.namesOurKeys, sessionTypes: mapping.sessionTypes });
  }
}
