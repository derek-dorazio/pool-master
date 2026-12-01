import { SportStat } from '@poolmaster/shared/domain';
import type { GamePlayerScoreRepository, GamePlayerStatRepository } from '@poolmaster/shared/db';
import { GamePlayerScoreConflictError, GamePlayerScoreService } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';

const GAME = { sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchId: 'match-1', sportLeagueId: 'league-1', platformScoringProfileIds: ['profile-1'] };

/** A score store whose write is refused by a scoring alongside for its first `conflicts` tries. */
function scoresRefusing(conflicts: number) {
  let refusals = conflicts;
  const writes: unknown[] = [];
  const scores: GamePlayerScoreRepository = {
    findScoringGames: async () => [GAME],
    findProfileWeights: async () => new Map([['profile-1', [{ stat: SportStat.GOALS, points: 2, perUnits: 1 }]]]),
    replaceGameScores: async (input) => {
      writes.push(input.rows);
      if (refusals === 0) return true;
      refusals -= 1;
      return false;
    },
  };
  return { scores, writes };
}

/** The Game's stats, a goal more on each read, as a box score changing between the two tries. */
function statsGrowing(): Pick<GamePlayerStatRepository, 'findGameStats'> {
  let goals = 0;
  return {
    findGameStats: async () => {
      goals += 1;
      return [{ sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat: SportStat.GOALS, value: goals }];
    },
  };
}

describe('GamePlayerScoreService.scoreGames when another scoring of the same Game writes first', () => {
  it('reads the stats again and writes the scores from the newer read', async () => {
    const { scores, writes } = scoresRefusing(1);
    const counts = await new GamePlayerScoreService({ scores, stats: statsGrowing() }).scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] });
    expect(counts).toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(writes).toEqual([
      [expect.objectContaining({ participantId: 'player-1', value: 2 })],
      [expect.objectContaining({ participantId: 'player-1', value: 4 })],
    ]);
  });

  it('fails with a conflict, leaving the job retry to score again, when the second write is refused too', async () => {
    const { scores, writes } = scoresRefusing(2);
    await expect(new GamePlayerScoreService({ scores, stats: statsGrowing() }).scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] }))
      .rejects.toBeInstanceOf(GamePlayerScoreConflictError);
    expect(writes).toHaveLength(2);
  });
});
