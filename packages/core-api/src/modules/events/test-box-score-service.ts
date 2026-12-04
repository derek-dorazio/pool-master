/**
 * A test event's box score (#2031, slice 27.1): a root admin's per-player stat lines for one Game
 * of a test event, the way test data gives a Clutch Card something to score. The lines go through
 * the one box score writer the feed's lines go through (`GamePlayerStatWriter`), so the Game's
 * players are scored, and a settled card's warning is raised, exactly as for the feed. A real
 * event's box scores come from its feed alone (ADR 0013): the route checks first that the event
 * is a test event (`SportEventService.requireTestEvent`).
 */

import type { GamePlayerStatRepository } from '@poolmaster/shared/db';
import type { ApiErrorCode, GameBoxScoreRequest, GameBoxScoreResponse } from '@poolmaster/shared/dto';
import type { GamePlayerStatWriter } from '../ingestion/stats/game-player-stat-writer';

export class TestBoxScoreError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'TestBoxScoreError';
  }
}

export interface TestBoxScoreServiceDeps {
  stats: Pick<GamePlayerStatRepository, 'findStatGames' | 'findLeagueParticipantIds'>;
  writer: Pick<GamePlayerStatWriter, 'writeTestGame'>;
}

export class TestBoxScoreService {
  constructor(private readonly deps: TestBoxScoreServiceDeps) {}

  /**
   * Writes the lines onto the event's Game, all or none: 404 BOX_SCORE_GAME_NOT_FOUND for a Game
   * not in the event; 422 BOX_SCORE_PLAYER_NOT_IN_LEAGUE for a player who is not one of the
   * event's league's participants; 422 BOX_SCORE_TEAM_NOT_IN_GAME for a line whose team is not a
   * side of the Game and whose player has no side there either. Reads in a fixed number of
   * queries, however many lines.
   */
  async write(input: { sportLeagueId: string; sportEventId: string; sportEventRoundMatchGameId: string; body: GameBoxScoreRequest }): Promise<GameBoxScoreResponse> {
    const { sportLeagueId, sportEventId, sportEventRoundMatchGameId, body } = input;
    const [games, inLeague] = await Promise.all([
      this.deps.stats.findStatGames({ sportLeagueId, providerCode: null, sportEventRoundMatchGameIds: [sportEventRoundMatchGameId] }),
      this.deps.stats.findLeagueParticipantIds({ sportLeagueId, participantIds: body.lines.flatMap((line) => [line.participantId, line.teamParticipantId]) }),
    ]);
    const game = games.find((each) => each.sportEventId === sportEventId);
    if (game === undefined) {
      throw new TestBoxScoreError(`Game ${sportEventRoundMatchGameId} is not in event ${sportEventId}.`, 'BOX_SCORE_GAME_NOT_FOUND', 404);
    }
    const outsider = body.lines.find((line) => !inLeague.has(line.participantId) || !inLeague.has(line.teamParticipantId));
    if (outsider !== undefined) {
      throw new TestBoxScoreError(`Participant ${outsider.participantId} or team ${outsider.teamParticipantId} is not in the event's league.`, 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE', 422);
    }
    const sides = new Set(game.sides.map((side) => side.participantId));
    const offSide = body.lines.find((line) => !sides.has(line.teamParticipantId) && !sides.has(line.participantId));
    if (offSide !== undefined) {
      throw new TestBoxScoreError(`Team ${offSide.teamParticipantId} is not a side of Game ${sportEventRoundMatchGameId}.`, 'BOX_SCORE_TEAM_NOT_IN_GAME', 422);
    }
    const written = await this.deps.writer.writeTestGame({
      sportLeagueId,
      game,
      lines: body.lines.map((line) => ({ game, participantId: line.participantId, teamParticipantId: line.teamParticipantId, stats: line.stats, source: line })),
    });
    return { changed: written.changedGameIds.length > 0, rowsWritten: written.rowsWritten };
  }
}
