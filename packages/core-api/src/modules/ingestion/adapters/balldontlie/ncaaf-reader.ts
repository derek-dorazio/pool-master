/**
 * The BALLDONTLIE college football reads behind the adapter (#1496): each season's slate as an
 * event named by the season's id, its games, every college football team, and the scores of the
 * games played around now. An event is read by its scope's season (#2182, 10h.2d), never by an id
 * built for it. The games and teams endpoints name no paid tier in the vendor's document.
 */

import { ProviderSeasonType, samePlace, SlotProviderMatchType, type ProviderPlace, type ProviderWeekPoll, type Sport } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderRosterPlayer, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { ncaafGameListSchema, ncaafPlayerListSchema, ncaafRankingListSchema, ncaafTeamListSchema, type NcaafGame } from './ncaaf-contract';
import { participantFeedId } from './participant-feed-id';
import { readRoster } from './roster-read';
import {
  ncaafWeekPlace,
  teamsOfGames,
  toCfpGameScoreUpdates,
  toNcaafScheduledGames,
  toNcaafSeasonEvent,
  toNcaafTeamParticipant,
  toNcaafWeekGames,
} from './ncaaf-mapping';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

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
  async seasonEvents(season: number): Promise<SportEvent[]> {
    const games = await this.gamesOf(season);
    return games.length === 0 ? [] : [toNcaafSeasonEvent(this.sport, season, games, this.paths.games)];
  }

  /**
   * The season's slate with the teams its games have; null when the vendor has no game yet. The
   * feed names no field size: the CFP's field is its seated teams (10h.2d).
   */
  async eventDetails(season: number): Promise<SportEventDetail | null> {
    const games = await this.gamesOf(season);
    if (games.length === 0) return null;
    return { ...toNcaafSeasonEvent(this.sport, season, games, this.paths.games), participants: teamsOfGames(this.sport, games, this.paths.games), games: toNcaafScheduledGames(games, this.paths.games) };
  }

  /**
   * A week event's read (#2165): the season's games at the week places its slots map, each in its
   * week's round, with their teams as its field, and the scores of those games; null details when the
   * vendor lists none of them yet. The vendor's games carry their week, so a week event never reads
   * another week's games.
   */
  weekPlaceReads(season: number, places: readonly ProviderPlace[]): { details: () => Promise<SportEventDetail | null>; liveScores: () => Promise<LiveScoreResult> } {
    const gamesAt = async () => (await this.gamesOf(season)).filter((game) => {
      const place = ncaafWeekPlace(game);
      return place !== null && places.some((each) => samePlace(each, place));
    });
    return {
      details: async () => {
        const games = await gamesAt();
        if (games.length === 0) return null;
        return { ...toNcaafSeasonEvent(this.sport, season, games, this.paths.games), participants: teamsOfGames(this.sport, games, this.paths.games), games: toNcaafWeekGames(games, this.paths.games) };
      },
      liveScores: async () => ({ category: 'GAME', games: toCfpGameScoreUpdates(await gamesAt(), this.paths.games) }),
    };
  }

  /** Every college football team the vendor lists. */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(this.paths.teams, {}, ncaafTeamListSchema);
    return page.data.map((team) => toNcaafTeamParticipant(this.sport, team, this.paths.teams));
  }

  /**
   * The league's roster (#2930): every active player, each with their team and position code,
   * through the one roster read. The endpoint lists the vendor's current players and takes no
   * season, so it answers for the league's current Season, the only one the roster sync reads.
   */
  async roster(): Promise<ProviderRosterPlayer[]> {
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
  async liveScores(): Promise<LiveScoreResult> {
    const now = this.now();
    const dates = [now - MS_PER_DAY, now, now + MS_PER_DAY].map((moment) => calendarDate(new Date(moment)));
    const games = await this.client.getAllPages(this.paths.games, { 'dates[]': dates }, ncaafGameListSchema);
    return { category: 'GAME', games: toCfpGameScoreUpdates(games, this.paths.games) };
  }

  /**
   * The season's games, numbered by the year the season starts, as the vendor numbers them: the
   * regular season, title games, bowls and playoff together. The vendor's games path takes no season
   * type (#2165), so the slot mappings name none to ask for; the matcher sorts the weeks.
   */
  private gamesOf(season: number): Promise<NcaafGame[]> {
    return this.client.getAllPages(this.paths.games, { 'seasons[]': [season] }, ncaafGameListSchema);
  }
}
