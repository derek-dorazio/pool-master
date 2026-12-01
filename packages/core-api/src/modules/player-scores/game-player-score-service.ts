/**
 * The composite score writer (#2027, plan §5): the one writer of `SportEventRoundMatchGamePlayerScore`.
 * It scores each Game's players under the league's profile and every profile a contest still
 * running on the Game's slot names, from the Game's stat rows as they stand, and replaces only
 * those Games' rows under those profiles. A player with any stat row in the Game gets a row under
 * each profile, 0 where the profile weighs none of their stats.
 *
 * It runs as the `SCORE_GAME_PLAYERS` job, which a box score write queues for the Games it changed.
 */

import type { GamePlayerScoreRepository, GamePlayerScoreRow, GamePlayerStatRepository } from '@poolmaster/shared/db';
import { compositeScore, type PlayerGameStats } from './composite-score';

export interface GamePlayerScoreServiceDeps {
  scores: GamePlayerScoreRepository;
  stats: Pick<GamePlayerStatRepository, 'findGameStats'>;
}

/** What one scoring did. */
export interface GamePlayerScoreCounts {
  gamesScored: number;
  rowsWritten: number;
}

export class GamePlayerScoreService {
  constructor(private readonly deps: GamePlayerScoreServiceDeps) {}

  async scoreGames(input: { sportLeagueId: string; sportEventRoundMatchGameIds: readonly string[] }): Promise<GamePlayerScoreCounts> {
    const games = (await this.deps.scores.findScoringGames(input.sportEventRoundMatchGameIds))
      .filter((game) => game.sportLeagueId === input.sportLeagueId && game.platformScoringProfileIds.length > 0);
    if (games.length === 0) return { gamesScored: 0, rowsWritten: 0 };
    const [weights, statRows] = await Promise.all([
      this.deps.scores.findProfileWeights([...new Set(games.flatMap((game) => game.platformScoringProfileIds))]),
      this.deps.stats.findGameStats(games.map((game) => game.sportEventRoundMatchGameId)),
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
    await this.deps.scores.replaceGameScores({ sportLeagueId: input.sportLeagueId, games, rows });
    return { gamesScored: games.length, rowsWritten: rows.length };
  }
}
