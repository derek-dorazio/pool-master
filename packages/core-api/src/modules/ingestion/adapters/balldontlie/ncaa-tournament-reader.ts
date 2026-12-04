/**
 * The BALLDONTLIE NCAA basketball tournament reads behind the adapter (#1496), for one league,
 * men's or women's: each season's tournament as an event, its teams with their seeds, its games (the bracket is its Season seats', 10h.2f.1b), every Division I team, and the
 * tournament's game scores. The bracket endpoints need the GOAT tier;
 * the teams lists name no paid tier.
 */

import type { ProviderDateSpan, ProviderEventScope, ProviderSeasonType, Sport } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderRegularSeasonGame, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { CompetitionStatusState } from './competition-status';
import { calendarDate, dateSpanQuery, START_END_DATE_REQUEST, startsInSpan } from './provider-slot-places';
import { ncaabBracketListSchema, ncaaBracketListSchema, ncaaTeamListSchema, type NcaaBracketGame, type NcaaGame, type NcaaTournamentLeague } from './ncaa-tournament-contract';
import {
  listedGameId,
  listedTeamIds,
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

  /**
   * A season's games starting in a span (#2142, 26.4), each with its id, start, teams and whether
   * it is completed. The games list takes no season type, so the span alone keeps the read to the regular
   * season: the first-game read asks only for weeks from the Season's start, long before any
   * conference tournament or the NCAA Tournament (a reference-data check holds the weeks to that).
   * The vendor's games list marks no exhibition, and its documents list none: an exhibition it did
   * list in a Season's first weeks would be taken as the first game, so the January feed check on
   * the paid key (#2029) confirms November's lists hold none.
   */
  async regularSeasonGames(season: number, span: ProviderDateSpan): Promise<ProviderRegularSeasonGame[]> {
    const games = await this.gamesIn(span);
    return games.flatMap((game) => (game.date === undefined || (game.season !== undefined && game.season !== season) ? [] : [{
      providerGameId: listedGameId(this.league, game),
      startsAt: new Date(game.date),
      completed: game.status_state === CompetitionStatusState.FINAL,
      teams: listedTeamIds(this.league, game),
    }]));
  }

  /** The games list's games in a span, by its first and last calendar day (UTC); none for no span. */
  private async gamesIn(span: ProviderDateSpan | null): Promise<NcaaGame[]> {
    if (span === null) return [];
    const games = await this.client.getAllPages(this.league.paths.games, dateSpanQuery(START_END_DATE_REQUEST, span), this.league.gameListSchema);
    // The days hold the span; a game outside it is not one of the span's.
    return games.filter((game) => game.date !== undefined && startsInSpan(Date.parse(game.date), span));
  }

  private bracketOf(season: number): Promise<NcaaBracketGame[]> {
    // The men's bracket names each game's region; the women's document has none to read.
    return this.client.getAllPages(this.league.paths.bracket, { season }, this.league.bracketRegions ? ncaabBracketListSchema : ncaaBracketListSchema);
  }
}
