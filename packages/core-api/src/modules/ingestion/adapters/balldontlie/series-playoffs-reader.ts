/**
 * The reads of a best-of-series playoffs (#1496), shared by every league whose playoffs are
 * series: each season's postseason as an event, its teams, every team of the league, and the
 * postseason's game scores. A league supplies its reads, already normalized; this does the
 * rest through `series-playoffs.ts`.
 *
 * A postseason's scores are every one of its games on each sync, never only the latest: the GAME
 * writer counts a series' wins from the games it is handed (#1545).
 */

import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { DateRange, ProviderParticipant, ProviderPlayoffSeed, SportEvent, SportEventDetail } from '../../core/provider-interface';
import {
  playoffsScopeId,
  toPlayoffsEvent,
  toPlayoffsEvents,
  toPlayoffsFieldParticipants,
  toPlayoffsGameScoreUpdates,
  toPlayoffSeriesGames,
  toPlayoffsTeamParticipant,
  toPlayInGames,
  type PlayoffGame,
  type PostseasonGames,
  type PlayoffsLeague,
  type PlayoffTeam,
} from './series-playoffs';

/** A league's own reads, normalized. */
export interface PlayoffsSource {
  league: PlayoffsLeague;
  /**
   * A season's postseason games as the league's games endpoint returns them for its postseason
   * query. The reader keeps only the games marked as that season's postseason, so an endpoint
   * that ignores a filter cannot pass a regular season or another season off as the playoffs.
   */
  games(season: number): Promise<PlayoffGame[]>;
  /**
   * A season's play-in games, for a league whose feed sends its play-in as a season type of its
   * own (#2369); absent where the feed sends none. The reader keeps that season's games, whatever
   * the vendor's postseason mark on them says.
   */
  playInGames?(season: number): Promise<PlayoffGame[]>;
  /** Every team of the league. */
  teams(): Promise<PlayoffTeam[]>;
  /**
   * Each team's playoff seed as the league's feed sends it for a season, by the team's feed id
   * (`participantFeedId`), for a league whose feed sends seeds (the WNBA's `playoff_seed`); a team it seeds nowhere is
   * left out, read only when a root admin loads the Season's seats (#2182). A league whose feed sends
   * none has no read here: a root admin keys its seats in. Seeds are never worked out from a rank or a record.
   */
  seeds?(season: number): Promise<ReadonlyMap<string, number>>;
}

/** A range spanning more seasons than this reads none. */
const MAX_SEASONS_READ = 3;

/** A league's playoffs as one event a season. */
export class PlayoffsReader {
  constructor(private readonly source: PlayoffsSource) {}

  /**
   * One season's playoffs, when `season` names it (the events sync asks for a Season by its id,
   * #2003); otherwise the playoffs whose first game starts inside `dateRange`: the seasons whose
   * playoffs fall in one of its years. With neither, or a range too wide to walk, it reads none. A
   * season whose postseason has no game scheduled yet lists nothing.
   */
  async upcomingEvents(dateRange?: DateRange, season?: number): Promise<SportEvent[]> {
    const games: { series: PlayoffGame[]; playIn: PlayoffGame[] } = { series: [], playIn: [] };
    for (const each of season === undefined ? this.seasonsFor(dateRange) : [season]) {
      const read = await this.postseasonGames(each);
      games.series.push(...read.series);
      games.playIn.push(...read.playIn);
    }
    return toPlayoffsEvents(this.source.league, games)
      .filter((event) => season !== undefined || !dateRange || (event.startDate >= dateRange.from && event.startDate <= dateRange.to));
  }

  /**
   * A season's playoffs with the teams in them, each series as one game of the slate; null when
   * the vendor has no postseason game yet, play-in or series: a play-in is read before the vendor
   * lists any series game, so its games place and score while it is played. Its bracket is the Season's seats, which a root admin
   * sets (#2182): the field carries no seed.
   */
  async eventDetails(season: number): Promise<SportEventDetail | null> {
    const games = await this.postseasonGames(season);
    if (games.series.length + games.playIn.length === 0) return null;
    const { league } = this.source;
    return {
      ...toPlayoffsEvent(league, season, games),
      participants: toPlayoffsFieldParticipants(league, [...games.playIn, ...games.series]),
      games: [...toPlayInGames(games.playIn), ...toPlayoffSeriesGames(games.series)],
    };
  }

  /**
   * The season's playoff seeds as the league's feed sends them (#2182, 10h.2c.4), read only when a
   * root admin loads the Season's seats; none for a league whose feed sends none. A refusal by the
   * plan is thrown, so the admin sees it.
   */
  async playoffSeeds(season: number): Promise<ProviderPlayoffSeed[]> {
    if (this.source.seeds === undefined) return [];
    const seeds = await this.source.seeds(season);
    return [...seeds].map(([externalId, seed]) => ({ externalId, seed, groupValue: null }));
  }

  /** Every team of the league. */
  async teams(): Promise<ProviderParticipant[]> {
    return (await this.source.teams()).map((team) => toPlayoffsTeamParticipant(this.source.league, team));
  }

  /** Every game of a season's postseason, with its teams, state and score. */
  async liveScores(season: number): Promise<LiveScoreResult> {
    const games = await this.postseasonGames(season);
    return { category: 'GAME', externalEventId: playoffsScopeId(this.source.league, season), games: toPlayoffsGameScoreUpdates(games) };
  }

  /**
   * The season's games the vendor marks as its postseason, whatever the query's filters did, and
   * its play-in's games of that season where the league's feed sends them.
   */
  private async postseasonGames(season: number): Promise<PostseasonGames> {
    const [games, playIn] = await Promise.all([this.source.games(season), this.source.playInGames?.(season) ?? Promise.resolve([])]);
    return {
      series: games.filter((game) => game.postseason && game.season === season),
      playIn: playIn.filter((game) => game.season === season),
    };
  }

  private seasonsFor(dateRange?: DateRange): number[] {
    if (!dateRange) return [];
    const { playoffYearOffset } = this.source.league;
    const first = dateRange.from.getUTCFullYear() - playoffYearOffset;
    const count = dateRange.to.getUTCFullYear() - playoffYearOffset - first + 1;
    return count <= MAX_SEASONS_READ ? Array.from({ length: count }, (_, index) => first + index) : [];
  }
}

