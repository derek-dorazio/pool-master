/**
 * The BALLDONTLIE NCAA basketball tournament reads behind the adapter (#1496), for one league,
 * men's or women's: each season's tournament as an event, its teams with their seeds, its games (the bracket is its Season seats', 10h.2f.1b), every Division I team, and the
 * tournament's game scores. The bracket endpoints need the GOAT tier;
 * the teams lists name no paid tier.
 */

import type { ProviderDateSpan, ProviderEventScope, ProviderSeasonType, Sport } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { ProviderParticipant, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { ncaabBracketListSchema, ncaaBracketListSchema, ncaaTeamListSchema, type NcaaBracketGame, type NcaaGame, type NcaaTournamentLeague } from './ncaa-tournament-contract';
import {
  toNcaaFieldParticipants,
  toNcaaGameScoreUpdates,
  toNcaaListedGameScoreUpdates,
  toNcaaListedParticipants,
  toNcaaListedScheduledGames,
  toNcaaScheduledGames,
  toNcaaTeamParticipant,
  toNcaaTournamentEvent,
} from './ncaa-tournament-mapping';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** A `format: date` query value: the UTC calendar date. */
const calendarDate = (moment: Date) => moment.toISOString().slice(0, 10);

export class NcaaTournamentReader {
  constructor(
    private readonly client: BalldontlieClient,
    private readonly league: NcaaTournamentLeague,
    private readonly sport: Sport,
    private readonly now: () => number,
  ) {}

  /**
   * One Season's slate, named by the Season's provider id (the events sync asks for a Season by its
   * id, #2003): its tournament's bracket, and the games list's games in the span of the Season's
   * date windows (#2155: its conference tournaments'), which name no tournament and are placed by
   * their teams' seats. Nothing when the vendor has neither yet.
   */
  async seasonEvents(providerSeasonId: string, season: number, _seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderDateSpan | null): Promise<SportEvent[]> {
    const [games, listed] = await Promise.all([this.bracketOf(season), this.gamesIn(dateWindow)]);
    return games.length === 0 && listed.length === 0 ? [] : [toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, games, listed)];
  }

  /**
   * The Season's event with its teams and games. An event playing slots placed by date window
   * (#2155: a conference tournament) is the games list's games in their span, with their teams;
   * any other is the tournament's bracket. Null when the vendor has none.
   */
  async eventDetails(providerSeasonId: string, season: number, _seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<SportEventDetail | null> {
    if (dateWindow !== null) {
      const listed = await this.gamesIn(dateWindow.span);
      if (listed.length === 0) return null;
      return {
        ...toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, [], listed),
        participants: toNcaaListedParticipants(this.league, this.sport, listed),
        games: toNcaaListedScheduledGames(this.league, listed),
      };
    }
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
    const page = await this.client.get(this.league.paths.teams, {}, ncaaTeamListSchema);
    return page.data.map((team) => toNcaaTeamParticipant(this.league, this.sport, team));
  }

  /**
   * The scores of the games of yesterday, today and tomorrow (UTC), the ones that can be live now,
   * from the games list, which also says which of their periods are over (#2476). An event playing
   * slots placed by date window (#2155: a conference tournament) takes every such game: the GAME
   * writer links each only to the match whose teams it has. Any other takes every bracket game
   * with its teams decided, each from its games list row where it has one.
   */
  async liveScores(season: number, _seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<LiveScoreResult> {
    const now = this.now();
    const dates = [now - MS_PER_DAY, now, now + MS_PER_DAY].map((moment) => calendarDate(new Date(moment)));
    const listed = this.client.getAllPages(this.league.paths.games, { 'dates[]': dates }, this.league.gameListSchema);
    if (dateWindow !== null) return { category: 'GAME', games: toNcaaListedGameScoreUpdates(this.league, await listed) };
    const [games, rows] = await Promise.all([this.bracketOf(season), listed]);
    return { category: 'GAME', games: toNcaaGameScoreUpdates(this.league, games, rows) };
  }

  /** The games list's games in a span, by its first and last calendar day (UTC); none for no span. */
  private async gamesIn(span: ProviderDateSpan | null): Promise<NcaaGame[]> {
    if (span === null) return [];
    const games = await this.client.getAllPages(this.league.paths.games, { start_date: calendarDate(span.startsAt), end_date: calendarDate(new Date(span.endsAt.getTime() - 1)) }, this.league.gameListSchema);
    // The days hold the span; a game outside it is not one of the span's.
    return games.filter((game) => game.date !== undefined && Date.parse(game.date) >= span.startsAt.getTime() && Date.parse(game.date) < span.endsAt.getTime());
  }

  private bracketOf(season: number): Promise<NcaaBracketGame[]> {
    // The men's bracket names each game's region; the women's document has none to read.
    return this.client.getAllPages(this.league.paths.bracket, { season }, this.league.bracketRegions ? ncaabBracketListSchema : ncaaBracketListSchema);
  }
}
