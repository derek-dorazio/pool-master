/**
 * The BALLDONTLIE NCAA basketball tournament reads behind the adapter (#1496), for one league,
 * men's or women's: each season's tournament as an event, its teams with their seeds, its games (the bracket is its Season seats', 10h.2f.1b), every Division I team, and the
 * tournament's game scores. The bracket endpoints need the GOAT tier;
 * the teams lists name no paid tier.
 */

import type { ProviderDateSpan, ProviderEventScope, ProviderSeasonType, Sport } from '@poolmaster/shared/domain';
import { StartPrecision, DAY_MS } from '@poolmaster/shared/domain';
import type { ProviderLiveScores, ProviderParticipant, ProviderRegularSeasonGame, ProviderRosterPlayer, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import type { BalldontlieClient } from './balldontlie-client';
import { CompetitionStatusState } from './competition-status';
import { calendarDate, dateSpanQuery, START_END_DATE_REQUEST, startsInSpan } from './provider-slot-places';
import { ncaabBracketListSchema, ncaaBracketListSchema, ncaaPlayerListSchema, ncaaTeamListSchema, type NcaaBracketGame, type NcaaGame, type NcaaTournamentLeague } from './ncaa-tournament-contract';
import { readRoster } from './roster-read';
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
import { weekEventDetail } from './week-event-detail';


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
        failedRows: [],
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
      failedRows: [],
    };
  }

  /**
   * The league's roster (#2930): every active player, each with their team and position code,
   * through the one roster read. The endpoint lists the vendor's current players and takes no
   * season, so it answers for the league's current Season, the only one the roster sync reads. A
   * property, not a method, so the season-slate reader can hand it on unbound.
   */
  readonly roster = (): Promise<FeedRows<ProviderRosterPlayer>> =>
    // The vendor states a college basketball player's position code in `position`.
    readRoster(this.client, this.league.paths.activePlayers, {}, ncaaPlayerListSchema, (player) => ({
      id: player.id,
      firstName: player.first_name,
      lastName: player.last_name,
      positionCode: player.position ?? undefined,
      team: player.team === undefined ? undefined : { id: player.team.id, name: player.team.full_name },
    }));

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
  async liveScores(season: number, _seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<ProviderLiveScores> {
    const now = this.now();
    const dates = [now - DAY_MS, now, now + DAY_MS].map((moment) => calendarDate(new Date(moment)));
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
    const games = await this.seasonGamesIn(season, span);
    // A game listed before its teams are known (#3252) is no first game of anyone's season.
    return games.flatMap((game) => {
      const teams = listedTeamIds(this.league, game);
      return game.date === undefined || teams === null ? [] : [{
        providerGameId: listedGameId(this.league, game),
        startsAt: new Date(game.date),
        startsAtPrecision: StartPrecision.DATE_TIME,
        completed: game.status_state === CompetitionStatusState.FINAL,
        teams: [teams.homeExternalId, teams.awayExternalId] as const,
      }];
    });
  }

  /**
   * A rating window's week event (26.4d): its weeks' games of the season (`regularSeasonGames`),
   * each a one-game match with no place, and their teams as its field; null for weeks with no game.
   */
  async weekDetails(providerSeasonId: string, season: number, weeks: readonly ProviderDateSpan[]): Promise<SportEventDetail | null> {
    const games = await this.weekGames(season, weeks);
    return weekEventDetail({
      providerSeasonId,
      sport: this.sport,
      participants: toNcaaListedParticipants(this.league, this.sport, games),
      games: toNcaaListedScheduledGames(this.league, games),
    });
  }

  /** The scores of a rating window's week event's games (26.4d): every game of its weeks. */
  async weekScores(season: number, weeks: readonly ProviderDateSpan[]): Promise<ProviderLiveScores> {
    return { category: 'GAME', games: toNcaaListedGameScoreUpdates(this.league, await this.weekGames(season, weeks)) };
  }

  /** The games of some weeks of a season, one read a week. */
  private async weekGames(season: number, weeks: readonly ProviderDateSpan[]): Promise<NcaaGame[]> {
    return (await Promise.all(weeks.map((week) => this.seasonGamesIn(season, week)))).flat();
  }

  /** The games list's games of a season in a span: a game the vendor names another season for is not one of its. */
  private async seasonGamesIn(season: number, span: ProviderDateSpan): Promise<NcaaGame[]> {
    return (await this.gamesIn(span)).filter((game) => game.season === undefined || game.season === season);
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
