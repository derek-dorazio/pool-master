/**
 * The BALLDONTLIE NCAA basketball tournament reads behind the adapter (#1496), for one league,
 * men's or women's: each season's tournament as an event, its teams with their seeds, its games (the bracket is its Season seats', 10h.2f.1b), every Division I team, and the
 * tournament's game scores. The bracket endpoints need the GOAT tier;
 * the teams lists name no paid tier.
 */

import type { ProviderDateSpan, ProviderEventScope, Sport } from '@poolmaster/shared/domain';
import { DAY_MS, ProviderSeasonType, seasonPlace, StartPrecision } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderLiveScores, ProviderParticipant, ProviderRegularSeasonGame, ProviderRosterPlayer, ProviderSeasonEvents, SportEventDetail } from '../../core/provider-interface';
import { seriesWaitsOnUnread, type UnreadGame } from '../../core/short-game-list';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import type { BalldontlieClient, VendorRows } from './balldontlie-client';
import { everyRow, fieldsOf, partlyRead, participantRows, unreadGame, usableRows } from './vendor-row';
import { CompetitionStatusState } from './competition-status';
import { calendarDate, dateSpanQuery, joinedRows, START_END_DATE_REQUEST, startsInSpan } from './provider-slot-places';
import { ncaabBracketGameSchema, ncaaBracketGameSchema, ncaaPlayerListSchema, ncaaTeamListSchema, type NcaaBracketGame, type NcaaGame, type NcaaTournamentLeague } from './ncaa-tournament-contract';
import { readRoster } from './roster-read';
import {
  listedGameId,
  listedTeamIds,
  toNcaaFieldParticipants,
  toNcaaGameScoreUpdates,
  toNcaaListedGamePlays,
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
  async seasonEvents(providerSeasonId: string, season: number, _seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderDateSpan | null): Promise<ProviderSeasonEvents> {
    const [bracketRows, windowRows] = await Promise.all([this.bracketOf(season), this.gamesIn(dateWindow)]);
    const bracket = partlyRead(bracketRows, this.league.paths.bracket);
    const inWindow = partlyRead(usableRows(windowRows, (game) => toNcaaListedGamePlays(this.league, [game])), this.league.paths.games);
    const placeOf = (raw: unknown) => {
      const { round } = fieldsOf(raw);
      return typeof round === 'number' ? seasonPlace(ProviderSeasonType.POSTSEASON, round) : null;
    };
    return {
      rows: bracket.rows.length === 0 && inWindow.rows.length === 0 ? [] : [toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, bracket.rows, inWindow.rows)],
      failedRows: [],
      unreadGames: [
        ...bracket.unread.map((row) => ({ failedRow: unreadGame(row, 'game_id').failedRow, place: placeOf(row.raw) })),
        // A game of the games list names no place: its window is found by its date and teams.
        ...inWindow.unread.map((row) => ({ failedRow: unreadGame(row).failedRow, place: null })),
      ],
    };
  }

  /**
   * The Season's event with its teams and games. An event playing slots placed by date window
   * (#2155: a conference tournament) is the games list's games in their span, with their teams;
   * any other is the tournament's bracket. Null when the vendor has none.
   */
  async eventDetails(providerSeasonId: string, season: number, _seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<SportEventDetail | null> {
    if (dateWindow !== null) {
      const inWindow = await this.gamesIn(dateWindow.span);
      const mapped = (listed: readonly NcaaGame[]) => ({
        ...toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, [], listed),
        participants: toNcaaListedParticipants(this.league, this.sport, listed),
        games: toNcaaListedScheduledGames(this.league, listed),
        failedRows: [],
      });
      // A game listed before its teams are known is no play, so the event's dates are asked of the whole list alone.
      const { rows, unread } = usableRows(inWindow, (game) => [toNcaaListedParticipants(this.league, this.sport, [game]), toNcaaListedScheduledGames(this.league, [game])]);
      if (rows.length === 0) {
        everyRow({ rows, unread }, this.league.paths.games);
        return null;
      }
      return { ...mapped(rows), unreadGames: unread.map((row) => unreadGame(row)) };
    }
    const { rows: games, unread } = usableRows(await this.bracketOf(season), (game) => toNcaaFieldParticipants(this.league, this.sport, [game]));
    if (games.length === 0) {
      everyRow({ rows: games, unread }, this.league.paths.bracket);
      return null;
    }
    // The bracket is the Season seats' (10h.2f.1b), set from the committee's published bracket,
    // never read from the feed's region order.
    return {
      ...toNcaaTournamentEvent(this.league, this.sport, providerSeasonId, games),
      participants: toNcaaFieldParticipants(this.league, this.sport, games),
      games: toNcaaScheduledGames(games),
      failedRows: [],
      unreadGames: unread.map((row) => unreadGame(row, 'game_id')),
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
  async teams(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.client.getRows(this.league.paths.teams, {}, ncaaTeamListSchema.shape.data.element), this.league.paths.teams, (team) => toNcaaTeamParticipant(this.league, this.sport, team));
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
    const listed = this.client.getAllRows(this.league.paths.games, { 'dates[]': dates }, this.league.gameSchema);
    if (dateWindow !== null) return this.listedScores(await listed);
    const [bracket, listedRows] = await Promise.all([this.bracketOf(season), listed]);
    const { rows, unread: unreadRows } = usableRows(listedRows, (game) => listedGameId(this.league, game));
    const { rows: games, unread } = usableRows(bracket, (game) => toNcaaGameScoreUpdates(this.league, [game], rows));
    // A bracket game takes its score from its games list row. One that did not read leaves its game out of
    // the scores, never on the bracket's word: the game of its id, else the one of its two teams, and where
    // neither read every bracket game the list did not answer for, since it may be any of them.
    const bracketIds = new Set(games.map((game) => String(game.game_id)));
    const listedIds = new Set(rows.map((row) => listedGameId(this.league, row)));
    const scores = toNcaaGameScoreUpdates(this.league, games, rows);
    const mayBe = (listedUnread: readonly UnreadGame[], game: GameScoreUpdate) => !listedIds.has(game.providerGameId) && seriesWaitsOnUnread(
      listedUnread,
      { teams: { homeExternalId: game.homeTeamExternalId, awayExternalId: game.awayTeamExternalId }, storedGameIds: new Set([game.providerGameId]) },
      (id) => bracketIds.has(id),
    );
    // A row that names a game or teams of none of the bracket's is another game of those days.
    const unreadOfBracket = unreadRows.map((row) => unreadGame(row)).filter((row) => (row.failedRow.externalId === undefined
      ? row.teams === null || scores.some((game) => mayBe([row], game))
      : bracketIds.has(row.failedRow.externalId)));
    return {
      category: 'GAME',
      games: scores.filter((game) => !mayBe(unreadOfBracket, game)),
      unreadGames: [...unread.map((row) => unreadGame(row, 'game_id')), ...unreadOfBracket],
    };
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
  async regularSeasonGames(season: number, span: ProviderDateSpan): Promise<FeedRows<ProviderRegularSeasonGame>> {
    const mapped = (games: readonly NcaaGame[]) => this.regularSeasonGamesOf(games);
    const { rows, unread } = partlyRead(usableRows(await this.seasonGamesIn(season, span), (game) => mapped([game])), this.league.paths.games);
    return { rows: mapped(rows), failedRows: unread.map((row) => unreadGame(row).failedRow) };
  }

  /** Listed games as regular-season games, without one listed before its teams are known (#3252): it is no first game of anyone's season. */
  private regularSeasonGamesOf(games: readonly NcaaGame[]): ProviderRegularSeasonGame[] {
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
    const { rows: games, unread } = usableRows(await this.weekGames(season, weeks), (game) => [toNcaaListedParticipants(this.league, this.sport, [game]), toNcaaListedScheduledGames(this.league, [game])]);
    if (games.length === 0) everyRow({ rows: games, unread }, this.league.paths.games);
    return weekEventDetail({
      providerSeasonId,
      sport: this.sport,
      participants: toNcaaListedParticipants(this.league, this.sport, games),
      games: toNcaaListedScheduledGames(this.league, games),
      unreadGames: unread.map((row) => unreadGame(row)),
    });
  }

  /** The scores of a rating window's week event's games (26.4d): every game of its weeks. */
  async weekScores(season: number, weeks: readonly ProviderDateSpan[]): Promise<ProviderLiveScores> {
    return this.listedScores(await this.weekGames(season, weeks));
  }

  /** The scores of games list rows, with those that could not be read beside them. */
  private listedScores(listed: VendorRows<NcaaGame>): ProviderLiveScores {
    const { rows, unread } = usableRows(listed, (game) => toNcaaListedGameScoreUpdates(this.league, [game]));
    return { category: 'GAME', games: toNcaaListedGameScoreUpdates(this.league, rows), unreadGames: unread.map((row) => unreadGame(row)) };
  }

  /** The games of some weeks of a season, one read a week. */
  private async weekGames(season: number, weeks: readonly ProviderDateSpan[]): Promise<VendorRows<NcaaGame>> {
    return joinedRows(await Promise.all(weeks.map((week) => this.seasonGamesIn(season, week))));
  }

  /** The games list's games of a season in a span: a game the vendor names another season for is not one of its. */
  private async seasonGamesIn(season: number, span: ProviderDateSpan): Promise<VendorRows<NcaaGame>> {
    const { rows, unread } = await this.gamesIn(span);
    const isOfSeason = (named: unknown) => typeof named !== 'number' || named === season;
    return { rows: rows.filter((game) => isOfSeason(game.season)), unread: unread.filter(({ raw }) => isOfSeason(fieldsOf(raw)['season'])) };
  }

  /** The games list's games in a span, by its first and last calendar day (UTC); none for no span. */
  private async gamesIn(span: ProviderDateSpan | null): Promise<VendorRows<NcaaGame>> {
    if (span === null) return { rows: [], unread: [] };
    const { rows, unread } = await this.client.getAllRows(this.league.paths.games, dateSpanQuery(START_END_DATE_REQUEST, span), this.league.gameSchema);
    // The days hold the span; a game outside it is not one of the span's. An unread one may be, unless its date reads and says not.
    const startOf = (date: unknown) => (typeof date === 'string' ? Date.parse(date) : Number.NaN);
    return {
      rows: rows.filter((game) => startsInSpan(startOf(game.date), span)),
      unread: unread.filter(({ raw }) => {
        const start = startOf(fieldsOf(raw)['date']);
        return Number.isNaN(start) || startsInSpan(start, span);
      }),
    };
  }

  private bracketOf(season: number): Promise<VendorRows<NcaaBracketGame>> {
    // The men's bracket names each game's region; the women's document has none to read.
    return this.client.getAllRows(this.league.paths.bracket, { season }, this.league.bracketRegions ? ncaabBracketGameSchema : ncaaBracketGameSchema);
  }
}
