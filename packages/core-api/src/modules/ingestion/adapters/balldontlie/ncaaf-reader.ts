/**
 * The BALLDONTLIE college football reads behind the adapter (#1496): each season's slate as an
 * event named by the season's id, its games, every college football team, and the scores of the
 * games played around now. An event is read by its scope's season (#2182, 10h.2d), never by an id
 * built for it. The games and teams endpoints name no paid tier in the vendor's document.
 */

import { ProviderSeasonType, SlotProviderMatchType, type ProviderPlace, type ProviderWeekPoll, type Sport, DAY_MS } from '@poolmaster/shared/domain';
import type { ProviderLiveScores, ProviderParticipant, ProviderRosterPlayer, ProviderSeasonEvents, SportEventDetail } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import type { BalldontlieClient, VendorRows } from './balldontlie-client';
import { everyRow, partlyRead, participantRows, unreadGame, usableRows } from './vendor-row';
import { NCAAF_GAMES_ENDPOINT, ncaafGameSchema, ncaafPlayerListSchema, ncaafRankingListSchema, ncaafTeamListSchema, type NcaafGame } from './ncaaf-contract';
import { participantFeedId } from './participant-feed-id';
import { readRoster } from './roster-read';
import {
  teamsOfGames,
  toCfpGameScoreUpdates,
  toNcaafScheduledGames,
  toNcaafSeasonEvent,
  toNcaafTeamParticipant,
  toNcaafWeekGames,
} from './ncaaf-mapping';
import { unreadSlateGames } from './provider-slot-places';


/** A `format: date` query value: the UTC calendar date. */
const calendarDate = (moment: Date) => moment.toISOString().slice(0, 10);

/** The endpoints a season's slate is read from. */
export interface SlateLeaguePaths {
  readonly games: string;
  readonly teams: string;
  readonly activePlayers: string;
  /** The season's weekly poll, by week (#2165). */
  readonly rankings: string;
}

export class NcaafReader {
  constructor(
    private readonly client: BalldontlieClient,
    /** The league's Provider league row's (#2442). */
    private readonly sport: Sport,
    /** Its league's row of the vendor's paths, handed in by the adapter (#2442). */
    private readonly paths: SlateLeaguePaths,
    private readonly now: () => number,
  ) {}

  /**
   * One Season's slate, the season the events sync asks for by its Season's id (#2003); nothing
   * when the vendor has no game of it yet.
   */
  async seasonEvents(season: number): Promise<ProviderSeasonEvents> {
    const mapped = (games: readonly NcaafGame[]) => toNcaafSeasonEvent(this.sport, season, games, this.paths.games);
    const { rows, unread } = partlyRead(usableRows(await this.gamesOf(season), (game) => mapped([game])), this.paths.games);
    return { rows: rows.length === 0 ? [] : [mapped(rows)], failedRows: [], unreadGames: unreadSlateGames(NCAAF_GAMES_ENDPOINT, unread) };
  }

  /**
   * The season's slate with the teams its games have; null when the vendor has no game yet. The
   * feed names no field size: the CFP's field is its seated teams (10h.2d).
   */
  async eventDetails(season: number): Promise<SportEventDetail | null> {
    const games = await this.gamesOf(season);
    return games.rows.length === 0 && games.unread.length === 0 ? null : this.detailOf(season, games, toNcaafScheduledGames);
  }

  /**
   * A week event's detail (#2165) from the games the shared slot-places read kept for its week
   * places (`readSlotGames` through `NCAAF_GAMES_ENDPOINT`): each game in its week's round, with
   * their teams as its field.
   */
  slotDetails(season: number, games: VendorRows<NcaafGame>): SportEventDetail {
    return this.detailOf(season, games, toNcaafWeekGames);
  }

  /** An event's detail from its listed games, scheduled by `toScheduled`, with those that could not be read beside them; a list in which none reads is refused. */
  private detailOf(season: number, listed: VendorRows<NcaafGame>, toScheduled: typeof toNcaafWeekGames): SportEventDetail {
    const path = this.paths.games;
    const mapped = (games: readonly NcaafGame[]) => ({ ...toNcaafSeasonEvent(this.sport, season, games, path), participants: teamsOfGames(this.sport, games, path), games: toScheduled(games, path), failedRows: [] });
    const { rows, unread } = usableRows(listed, (game) => mapped([game]));
    if (rows.length === 0) everyRow({ rows, unread }, path);
    return { ...mapped(rows), unreadGames: unread.map((row) => unreadGame(row)) };
  }

  /** Every college football team the vendor lists. */
  async teams(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.client.getRows(this.paths.teams, {}, ncaafTeamListSchema.shape.data.element), this.paths.teams, (team) => toNcaafTeamParticipant(this.sport, team, this.paths.teams));
  }

  /**
   * The league's roster (#2930): every active player, each with their team and position code,
   * through the one roster read. The endpoint lists the vendor's current players and takes no
   * season, so it answers for the league's current Season, the only one the roster sync reads.
   */
  async roster(): Promise<FeedRows<ProviderRosterPlayer>> {
    // The vendor states a college football player's position code in `position_abbreviation`.
    return readRoster(this.client, this.paths.activePlayers, {}, ncaafPlayerListSchema, (player) => ({
      id: player.id,
      firstName: player.first_name,
      lastName: player.last_name,
      positionCode: player.position_abbreviation ?? undefined,
      team: player.team === undefined ? undefined : { id: player.team.id, name: player.team.full_name },
    }));
  }

  /**
   * The season's poll for each week asked for (#2165), by the place its games are placed in: the
   * week of the season the vendor numbers its games by (`WHOLE_SEASON`). A week the vendor lists no
   * ranking for has none published; a place that names no such week has none either. Built from the
   * vendor's document only, and inert until a licensed key reads it: which poll the vendor sends,
   * and whether its week N is the poll published before week N's games, are checked on #2165.
   */
  async weekPolls(season: number, places: readonly ProviderPlace[]): Promise<ProviderWeekPoll[]> {
    return Promise.all(places.map(async (place): Promise<ProviderWeekPoll> => {
      const week = place.matchType === SlotProviderMatchType.SEASON_PLACE && place.seasonType === ProviderSeasonType.WHOLE_SEASON ? place.place : null;
      if (week === null) return { place, published: false };
      const page = await this.client.get(this.paths.rankings, { season, week }, ncaafRankingListSchema);
      const ranks = page.data.filter((ranking) => ranking.week === week).map((ranking) => ({ externalId: participantFeedId(ranking.team.id), rank: ranking.rank }));
      return ranks.length === 0 ? { place, published: false } : { place, published: true, ranks };
    }));
  }

  /**
   * The games of yesterday, today and tomorrow (UTC), with their teams, state and score: the ones
   * that can be live now. The GAME writer links each only to the bracket match whose teams it has.
   */
  async liveScores(): Promise<ProviderLiveScores> {
    const now = this.now();
    const dates = [now - DAY_MS, now, now + DAY_MS].map((moment) => calendarDate(new Date(moment)));
    const scores = (games: readonly NcaafGame[]) => toCfpGameScoreUpdates(games, this.paths.games);
    const { rows, unread } = usableRows(await this.client.getAllRows(this.paths.games, { 'dates[]': dates }, ncaafGameSchema), (game) => scores([game]));
    return { category: 'GAME', games: scores(rows), unreadGames: unread.map((row) => unreadGame(row)) };
  }

  /**
   * The season's games, numbered by the year the season starts, as the vendor numbers them: the
   * regular season, title games, bowls and playoff together. The vendor's games path takes no season
   * type (#2165), so the slot mappings name none to ask for; the matcher sorts the weeks.
   */
  private gamesOf(season: number): Promise<VendorRows<NcaafGame>> {
    return this.client.getAllRows(this.paths.games, { 'seasons[]': [season] }, ncaafGameSchema);
  }
}
