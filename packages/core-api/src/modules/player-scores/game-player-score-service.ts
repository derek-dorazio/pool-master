/**
 * The composite score writer (#2027, plan §5): the one writer of `SportEventRoundMatchGamePlayerScore`.
 * It scores each Game's players under the league's profile and every profile a contest still
 * running on the Game's slot names, from the Game's stat rows as they stand, and replaces only
 * those Games' rows under those profiles. Scores of a Game a rating window may hold rate its league
 * again (#2028). A player with any stat row in the Game gets a row under
 * each profile, 0 where the profile weighs none of their stats.
 *
 * A box score write calls it for the Games it changed, in the write's unit of work (#3118); a
 * rating run's `SCORE_GAME_PLAYERS` job calls it for Games scored under an older composite. Two
 * scorings of one Game can run together (that job and a box score write); when the other wrote
 * first, the scoring reads the stats again and writes once more.
 */

import type { Clock } from '../../core/clock';
import type { GamePlayerScoreRepository, GamePlayerScoreRow, GamePlayerStatRepository, GameToScore, PlatformScoringProfileRepository, PlayerPickContestReader, SportEventRepository } from '@poolmaster/shared/db';
import { DomainEventType } from '../domain-events/domain-event';
import type { EventResults } from '../events/event-derivations';
import { compositeScore, type PlayerGameStats } from './composite-score';

export interface GamePlayerScoreServiceDeps {
  scores: Pick<GamePlayerScoreRepository, 'findGameScores' | 'replaceGameScores'>;
  /** The Games, their stats, and the mark of a final box score. */
  stats: Pick<GamePlayerStatRepository, 'findGamesToScore' | 'findGameStats' | 'markFinalBoxScores'>;
  /** The composites the running contests on a Game's slot score by. */
  contests: Pick<PlayerPickContestReader, 'findCompositesOnSlots'>;
  profiles: Pick<PlatformScoringProfileRepository, 'findWeights'>;
  /** The Games' events' locks, taken before the scores' write (#3113). */
  eventRows: Pick<SportEventRepository, 'lockForWrite'>;
  /**
   * The results step (#3113): the scores' events get a new results version, with the write's
   * follow-ups (#2028: scores of a completed slot's Games rate the league again).
   */
  eventResults: Pick<EventResults, 'record'>;
  now: Clock;
}

/** A Game to score, with every profile it is scored under. */
interface ScoringGame extends GameToScore {
  /** Each once, in id order. */
  platformScoringProfileIds: readonly string[];
  /**
   * Whether a contest not yet final covering the Game's slot names a profile (#2681): its live
   * board is computed from these scores, so new ones change what they show.
   */
  contestScored: boolean;
}

/** What one scoring did. */
export interface GamePlayerScoreCounts {
  gamesScored: number;
  rowsWritten: number;
}

/** A scoring of the same Games wrote first twice running: the job fails and its retry scores again. */
class GamePlayerScoreConflictError extends Error {
  constructor(sportEventRoundMatchGameIds: readonly string[]) {
    super(`Another scoring of Games ${sportEventRoundMatchGameIds.join(', ')} wrote first twice`);
    this.name = 'GamePlayerScoreConflictError';
  }
}

/** The Games to score, and of them those whose first box score read since their final this is (#2670). */
export interface ScoreGamesInput {
  sportLeagueId: string;
  sportEventRoundMatchGameIds: readonly string[];
  finalBoxScoreGameIds?: readonly string[];
}

/** The one writer of players' composite Game scores. */
export class GamePlayerScoreService {
  constructor(private readonly deps: GamePlayerScoreServiceDeps) {}

  private now(): Date {
    return this.deps.now();
  }

  /**
   * Scores the Games' players. Each Game of `finalBoxScoreGameIds` (#2670), its first box score
   * read since its final, is marked after them, in the caller's unit of work, as having its final box score.
   */
  async scoreGames(input: ScoreGamesInput): Promise<GamePlayerScoreCounts> {
    const first = await this.scoreOnce(input);
    if (first !== null) return first;
    const second = await this.scoreOnce(input);
    if (second !== null) return second;
    throw new GamePlayerScoreConflictError(input.sportEventRoundMatchGameIds);
  }

  /**
   * The league's Games among those named, each with every profile it is scored under: the league's,
   * if it names one, and each a contest not yet final on the Game's slot names. Two reads.
   */
  private async gamesOfLeague(input: ScoreGamesInput): Promise<ScoringGame[]> {
    const games = (await this.deps.stats.findGamesToScore(input.sportEventRoundMatchGameIds)).filter((game) => game.sportLeagueId === input.sportLeagueId);
    const compositesBySlot = await this.deps.contests.findCompositesOnSlots(games.map((game) => game.seasonSlotId));
    return games.map((game) => {
      const composites = compositesBySlot.get(game.seasonSlotId);
      return {
        ...game,
        platformScoringProfileIds: [...new Set([...(game.leagueScoringProfileId === null ? [] : [game.leagueScoringProfileId]), ...(composites ?? [])])].sort(),
        contestScored: composites !== undefined,
      };
    });
  }

  /** One read and write of the Games' scores; null when another scoring wrote them first. */
  private async scoreOnce(input: ScoreGamesInput): Promise<GamePlayerScoreCounts | null> {
    const leagueGames = await this.gamesOfLeague(input);
    const games = leagueGames.filter((game) => game.platformScoringProfileIds.length > 0);
    const leagueGameIds = new Set(leagueGames.map((game) => game.sportEventRoundMatchGameId));
    const finalBoxScoreGameIds = (input.finalBoxScoreGameIds ?? []).filter((gameId) => leagueGameIds.has(gameId));
    if (games.length === 0) {
      await this.deps.stats.markFinalBoxScores(finalBoxScoreGameIds, this.now());
      return { gamesScored: 0, rowsWritten: 0 };
    }
    // The Games' events' locks before the scores the write is decided on are read (#3113): two
    // writers of one event's results come one after the other, each with its own results version.
    const sportEventIds = [...new Set(games.map((game) => game.sportEventId))];
    await this.deps.eventRows.lockForWrite(sportEventIds);
    const [weights, statRows, stored] = await Promise.all([
      this.deps.profiles.findWeights(games.flatMap((game) => game.platformScoringProfileIds)),
      this.deps.stats.findGameStats(games.map((game) => game.sportEventRoundMatchGameId)),
      this.deps.scores.findGameScores(games),
    ]);

    // Each Game's players, each with their stats in it.
    const statsByGame = new Map<string, Map<string, PlayerGameStats>>();
    for (const row of statRows) {
      const players = statsByGame.get(row.sportEventRoundMatchGameId) ?? new Map<string, PlayerGameStats>();
      players.set(row.participantId, { ...players.get(row.participantId), [row.stat]: row.value });
      statsByGame.set(row.sportEventRoundMatchGameId, players);
    }

    const rows: GamePlayerScoreRow[] = games.flatMap((game) => [...(statsByGame.get(game.sportEventRoundMatchGameId) ?? new Map<string, PlayerGameStats>())]
      .flatMap(([participantId, stats]) => game.platformScoringProfileIds.map((platformScoringProfileId) => ({
        sportEventRoundMatchId: game.sportEventRoundMatchId,
        sportEventRoundMatchGameId: game.sportEventRoundMatchGameId,
        participantId,
        platformScoringProfileId,
        value: compositeScore(weights.get(platformScoringProfileId) ?? [], stats),
      }))));
    // The same rows again, with no Game newly read final, write and queue nothing (#2809): a retry
    // or a second job for the same Games changes no score, so nothing that reads them runs again.
    const newlyFinal = finalBoxScoreGameIds.filter((gameId) => leagueGames.some((game) => game.sportEventRoundMatchGameId === gameId && !game.finalBoxScoreRead));
    if (newlyFinal.length === 0 && sameScoreRows(stored, rows)) return { gamesScored: games.length, rowsWritten: 0 };
    const written = await this.deps.scores.replaceGameScores({ sportLeagueId: input.sportLeagueId, games, rows });
    if (!written) return null;
    await this.deps.stats.markFinalBoxScores(finalBoxScoreGameIds, this.now());
    await this.deps.eventResults.record(sportEventIds, [{
      type: DomainEventType.GAME_PLAYER_SCORES_WRITTEN,
      sportLeagueId: input.sportLeagueId,
      inRatingWindow: games.some((game) => game.inRatingWindow),
      contestScoredSportEventIds: [...new Set(games.filter((game) => game.contestScored).map((game) => game.sportEventId))],
    }]);
    return { gamesScored: games.length, rowsWritten: rows.length };
  }
}

/** A score row's key and value, for comparing what a Game holds with what a scoring would write. */
function scoreRowKey(row: GamePlayerScoreRow): string {
  return JSON.stringify([row.sportEventRoundMatchGameId, row.participantId, row.platformScoringProfileId, row.value]);
}

/** Whether the rows stored are exactly the rows a scoring would write, in any order. */
function sameScoreRows(stored: readonly GamePlayerScoreRow[], rows: readonly GamePlayerScoreRow[]): boolean {
  if (stored.length !== rows.length) return false;
  const keys = new Set(stored.map(scoreRowKey));
  return rows.every((row) => keys.has(scoreRowKey(row)));
}
