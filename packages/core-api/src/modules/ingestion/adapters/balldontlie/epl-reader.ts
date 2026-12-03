/**
 * The BALLDONTLIE Premier League reads behind the adapter (#1496): a season's matches as one
 * event under its season id, a matchweek's teams, the season's teams, and a matchweek's scores. The
 * matches endpoint filters by season, dates or teams but not by matchweek, so a matchweek is read
 * as its season's matches (about four pages) and picked out by round number. The matches and
 * teams endpoints name no paid tier in the vendor's document.
 *
 * A postponed match keeps its round number when it is replayed weeks later, so its matchweek's
 * end date stretches to the replay and the matchweek stays under way until then. A linked
 * event takes no status from the feed, so this holds up no settlement: an admin settles a match
 * that is never replayed by cancelling it, as with loaded data.
 */

import type { ProviderParticipant, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import {
  EPL_MATCHES_PATH,
  EPL_TEAMS_PATH,
  toEplFieldParticipants,
  toEplGamesEvent,
  toEplSeasonEvents,
  toEplScheduledGames,
  toEplTeamParticipant,
} from './epl-mapping';
import { soccerMatchListSchema, soccerTeamListSchema, type SoccerMatch } from './soccer-contract';

export class EplReader {
  constructor(private readonly client: BalldontlieClient) {}

  /** One Season's slate, the season the events sync asks for by its Season's id (#2003). */
  async seasonEvents(season: number): Promise<SportEvent[]> {
    return toEplSeasonEvents(season, await this.matchesOf(season));
  }

  /**
   * A matchweek event's teams from its matches (#2182): the teams playing them, named from the
   * season's teams list. The event keeps the id it was asked by.
   */
  async slotDetails(eventId: string, season: number, matches: readonly SoccerMatch[]): Promise<SportEventDetail> {
    const teams = await this.client.get(EPL_TEAMS_PATH, { season }, soccerTeamListSchema);
    return { ...toEplGamesEvent(eventId, eventId, matches), participants: toEplFieldParticipants(matches, teams.data), games: toEplScheduledGames(matches) };
  }

  /**
   * The teams of the vendor's current season: the endpoint's own default when no season is named,
   * so nothing here works out a season from today's date (#2025).
   */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(EPL_TEAMS_PATH, {}, soccerTeamListSchema);
    return page.data.map(toEplTeamParticipant);
  }

  private matchesOf(season: number): Promise<SoccerMatch[]> {
    return this.client.getAllPages(EPL_MATCHES_PATH, { season }, soccerMatchListSchema);
  }
}
