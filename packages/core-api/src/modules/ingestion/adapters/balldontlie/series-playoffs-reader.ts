/**
 * The reads of a best-of-series playoffs (#1496), shared by every league whose playoffs are
 * series: each season's postseason as an event, its teams, every team of the league, and the
 * postseason's game scores. A league supplies its reads, already normalized; this does the
 * rest through `series-playoffs.ts`.
 *
 * A postseason's scores are every one of its games on each sync, never only the latest: the GAME
 * writer counts a series' wins from the games it is handed (#1545).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import { BalldontlieRequestError } from './balldontlie-client';
import type { DateRange, ProviderParticipant, SportEvent, SportEventDetail } from '../../core/provider-interface';
import {
  playoffsScopeId,
  toPlayoffsEvent,
  toPlayoffsEvents,
  toPlayoffsFieldParticipants,
  toPlayoffsGameScoreUpdates,
  toPlayoffSeriesGames,
  toPlayoffsTeamParticipant,
  type PlayoffGame,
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
  /** Every team of the league. */
  teams(): Promise<PlayoffTeam[]>;
  /**
   * Each team's playoff seed as the league's feed sends it for a season, by the team's feed id
   * (`participantFeedId`), for a league whose feed sends seeds (the WNBA's `playoff_seed`); a team it seeds nowhere is
   * left out. A league whose feed sends none has no read here: a root admin sets its seeds as the
   * Season's bracket seats (#2182). Seeds are never worked out from a rank or a record.
   */
  seeds?(season: number): Promise<ReadonlyMap<string, number>>;
}

/** A range spanning more seasons than this reads none. */
const MAX_SEASONS_READ = 3;

/** A league's playoffs as one event a season. */
export class PlayoffsReader {
  constructor(
    private readonly source: PlayoffsSource,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /**
   * One season's playoffs, when `season` names it (the events sync asks for a Season by its id,
   * #2003); otherwise the playoffs whose first game starts inside `dateRange`: the seasons whose
   * playoffs fall in one of its years. With neither, or a range too wide to walk, it reads none. A
   * season whose postseason has no game scheduled yet lists nothing.
   */
  async upcomingEvents(dateRange?: DateRange, season?: number): Promise<SportEvent[]> {
    const games: PlayoffGame[] = [];
    for (const each of season === undefined ? this.seasonsFor(dateRange) : [season]) {
      games.push(...await this.postseasonGames(each));
    }
    return toPlayoffsEvents(this.source.league, games)
      .filter((event) => season !== undefined || !dateRange || (event.startDate >= dateRange.from && event.startDate <= dateRange.to));
  }

  /**
   * A season's playoffs with the teams in them, each series as one game of the slate; null when
   * the vendor has no postseason game yet. Its bracket is the Season's seats (#2182), which the
   * field's seeds fill where the feed sends them.
   */
  async eventDetails(season: number): Promise<SportEventDetail | null> {
    const games = await this.postseasonGames(season);
    if (games.length === 0) return null;
    const { league } = this.source;
    const readSeeds = this.source.seeds?.bind(this.source);
    const seeds = readSeeds === undefined ? null : await this.unlessRefused(season, () => readSeeds(season));
    const participants = toPlayoffsFieldParticipants(league, games)
      .map((participant) => {
        const seed = seeds?.get(participant.externalId);
        return seed === undefined ? participant : { ...participant, seed };
      });
    return {
      ...toPlayoffsEvent(league, season, games),
      participants,
      rounds: league.rounds.length,
      games: toPlayoffSeriesGames(games),
    };
  }

  /**
   * The feed's seeds, or null when the plan does not include the standings (a 401 or 403): the
   * field and the series games still load, and the empty seats wait for a root admin. Any other
   * failure is thrown, so an outage still shows.
   */
  private async unlessRefused<Value>(season: number, read: () => Promise<Value>): Promise<Value | null> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof BalldontlieRequestError) || (error.status !== 401 && error.status !== 403)) throw error;
      this.logger?.warn(
        { action: 'balldontlie.playoffs.standingsRefused', league: this.source.league.key, season, path: error.path, status: error.status },
        'Read a series playoffs without its standings, which the plan does not include; a root admin sets its seeds',
      );
      return null;
    }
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

  /** The season's games the vendor marks as its postseason, whatever the query's filters did. */
  private async postseasonGames(season: number): Promise<PlayoffGame[]> {
    return (await this.source.games(season)).filter((game) => game.postseason && game.season === season);
  }

  private seasonsFor(dateRange?: DateRange): number[] {
    if (!dateRange) return [];
    const { playoffYearOffset } = this.source.league;
    const first = dateRange.from.getUTCFullYear() - playoffYearOffset;
    const count = dateRange.to.getUTCFullYear() - playoffYearOffset - first + 1;
    return count <= MAX_SEASONS_READ ? Array.from({ length: count }, (_, index) => first + index) : [];
  }
}

