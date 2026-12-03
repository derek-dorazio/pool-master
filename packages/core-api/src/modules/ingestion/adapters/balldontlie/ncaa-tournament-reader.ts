/**
 * The BALLDONTLIE NCAA basketball tournament reads behind the adapter (#1496), for one league,
 * men's or women's: each season's tournament as an event, its teams with their seeds, its games (the bracket is its Season seats', 10h.2f.1b), every Division I team, and the
 * tournament's game scores. The bracket endpoints need the GOAT tier;
 * the teams lists name no paid tier.
 */

import type { Sport } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { ProviderParticipant, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { ncaabBracketListSchema, ncaaBracketListSchema, ncaaTeamListSchema, type NcaaBracketGame } from './ncaa-tournament-contract';
import {
  bracketPathOf,
  teamsPathOf,
  toNcaaFieldParticipants,
  toNcaaGameScoreUpdates,
  toNcaaScheduledGames,
  toNcaaTeamParticipant,
  toNcaaTournamentEvent,
  type NcaaTournamentLeague,
} from './ncaa-tournament-mapping';

export class NcaaTournamentReader {
  constructor(
    private readonly client: BalldontlieClient,
    private readonly league: NcaaTournamentLeague,
    private readonly sport: Sport,
  ) {}

  /**
   * One Season's tournament as its slate, named by the Season's provider id (the events sync asks
   * for a Season by its id, #2003); nothing when the vendor has no bracket for it yet.
   */
  async seasonEvents(providerSeasonId: string, season: number): Promise<SportEvent[]> {
    const games = await this.bracketOf(season);
    return games.length === 0 ? [] : [toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, games)];
  }

  /** The season's tournament with its teams; null when the vendor has no bracket for it yet. */
  async eventDetails(providerSeasonId: string, season: number): Promise<SportEventDetail | null> {
    const games = await this.bracketOf(season);
    if (games.length === 0) return null;
    // The bracket is the Season seats' (10h.2f.1b), set from the committee's published bracket,
    // never read from the feed's region order.
    return {
      ...toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, games),
      participants: toNcaaFieldParticipants(this.league, this.sport, games),
      games: toNcaaScheduledGames(games),
    };
  }

  /** Every Division I team in the league. */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(teamsPathOf(this.league), {}, ncaaTeamListSchema);
    return page.data.map((team) => toNcaaTeamParticipant(this.league, this.sport, team));
  }

  /** Every bracket game with its teams decided, with its state and score. */
  async liveScores(season: number): Promise<LiveScoreResult> {
    const games = await this.bracketOf(season);
    return { category: 'GAME', games: toNcaaGameScoreUpdates(this.league, games) };
  }

  private bracketOf(season: number): Promise<NcaaBracketGame[]> {
    // The men's bracket names each game's region; the women's document has none to read.
    return this.client.getAllPages(bracketPathOf(this.league), { season }, this.league.bracketRegions ? ncaabBracketListSchema : ncaaBracketListSchema);
  }
}
