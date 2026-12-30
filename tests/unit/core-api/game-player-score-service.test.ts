import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { BackgroundJobType, SportStat } from '@poolmaster/shared/domain';
import type { GamePlayerScoreRepository, GamePlayerScoreRow, GameToScore, ScoringProfileWeight, StoredGamePlayerStatRow } from '@poolmaster/shared/db';
import { GamePlayerScoreService } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';

/** A Game to score, and the composites the contests not yet final on its slot score by: none when no such contest is on it. */
type TestGame = GameToScore & { contestComposites?: readonly string[] };

const GAME: TestGame = { sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchId: 'match-1', sportLeagueId: 'league-1', leagueScoringProfileId: 'profile-1', seasonSlotId: 'slot-1', inRatingWindow: false, sportEventId: 'event-1', finalBoxScoreRead: false };
const TWO_A_GOAL: ScoringProfileWeight = { stat: SportStat.GOALS, points: 2, perUnits: 1 };

const statRow = (value: number, stat: SportStat = SportStat.GOALS): StoredGamePlayerStatRow => (
  { id: 'stat-row-1', sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat, value }
);

/** The scorer over these Games, recording what it writes and which Games it marks final; a write is refused by a scoring alongside for its first `conflicts` tries. */
function scorerOver({ games = [GAME], statRows = () => [statRow(1)], weights = [TWO_A_GOAL], stored = [], conflicts = 0, now = () => new Date() }: {
  games?: readonly TestGame[]; statRows?: () => StoredGamePlayerStatRow[]; weights?: ScoringProfileWeight[]; stored?: GamePlayerScoreRow[]; conflicts?: number; now?: () => Date;
} = {}) {
  let refusals = conflicts;
  const writes: Array<Parameters<GamePlayerScoreRepository['replaceGameScores']>[0]> = [];
  const markedFinal: Array<{ ids: readonly string[]; at: Date }> = [];
  const eventResults = testEventResults();
  const service = calledVia(new GamePlayerScoreService({
    now,
    scores: {
      findGameScores: async () => stored,
      replaceGameScores: async (input) => {
        writes.push(input);
        if (refusals === 0) return true;
        refusals -= 1;
        return false;
      },
    },
    stats: {
      findGameStats: async () => statRows(),
      findGamesToScore: async () => [...games],
      markFinalBoxScores: async (ids, at) => { markedFinal.push({ ids, at }); },
    },
    contests: { findCompositesOnSlots: async () => new Map(games.flatMap((game) => (game.contestComposites === undefined ? [] : [[game.seasonSlotId, new Set(game.contestComposites)] as const]))) },
    profiles: { findWeights: async () => new Map([['profile-1', weights]]) },
    ...UNCONTENDED_EVENT_ROWS,
    eventResults,
  }), viaJobHandler);
  return { service, writes, markedFinal, eventResults };
}

/** The Game's stats, a goal more on each read, as a box score changing between the two tries. */
function goalsGrowing(): () => StoredGamePlayerStatRow[] {
  let goals = 0;
  return () => { goals += 1; return [statRow(goals)]; };
}

describe('GamePlayerScoreService.scoreGames when another scoring of the same Game writes first', () => {
  it('reads the stats again and writes the scores from the newer read', async () => {
    const { service, writes } = scorerOver({ conflicts: 1, statRows: goalsGrowing() });
    const counts = await service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] });
    expect(counts).toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(writes.map((write) => write.rows)).toEqual([
      [expect.objectContaining({ participantId: 'player-1', value: 2 })],
      [expect.objectContaining({ participantId: 'player-1', value: 4 })],
    ]);
  });

  it('fails with a conflict, leaving the job retry to score again and marking no Game final, when the second write is refused too', async () => {
    const { service, writes, markedFinal } = scorerOver({ conflicts: 2, statRows: goalsGrowing() });
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] }))
      .rejects.toMatchObject({ name: 'GamePlayerScoreConflictError' });
    expect(writes).toHaveLength(2);
    expect(markedFinal).toEqual([]);
  });
});

describe('GamePlayerScoreService.scoreGames over the Games it is asked for', () => {
  it('scores no Game of another league and no Game with no composite, and writes nothing', async () => {
    const { service, writes } = scorerOver({ games: [{ ...GAME, sportLeagueId: 'league-2' }, { ...GAME, sportEventRoundMatchGameId: 'game-2', leagueScoringProfileId: null }], statRows: () => [] });

    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1', 'game-2'] })).resolves.toEqual({ gamesScored: 0, rowsWritten: 0 });
    expect(writes).toEqual([]);
  });

  it('sums each player\'s stats in a Game under the league\'s profile and each its contests name, scores 0 under a profile with no weights, and writes no row for a Game with no stats', async () => {
    const { service, writes } = scorerOver({
      games: [{ ...GAME, contestComposites: ['profile-1', 'profile-empty'] }, { ...GAME, sportEventRoundMatchGameId: 'game-quiet', seasonSlotId: 'slot-quiet' }],
      weights: [TWO_A_GOAL, { stat: SportStat.ASSISTS, points: 1, perUnits: 1 }],
      statRows: () => [statRow(1), statRow(3, SportStat.ASSISTS)],
    });

    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1', 'game-quiet'] })).resolves.toEqual({ gamesScored: 2, rowsWritten: 2 });
    expect(writes.map((write) => write.rows)).toEqual([[
      expect.objectContaining({ sportEventRoundMatchGameId: 'game-1', platformScoringProfileId: 'profile-1', value: 5 }),
      expect.objectContaining({ sportEventRoundMatchGameId: 'game-1', platformScoringProfileId: 'profile-empty', value: 0 }),
    ]]);
  });
});

describe('GamePlayerScoreService.scoreGames and the league\'s ratings', () => {
  const jobsWritten = async (game: Partial<TestGame>) => {
    const { service, eventResults } = scorerOver({ games: [{ ...GAME, ...game }] });
    await service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] });
    // The scores' follow-ups are the results step's, written with the event's new results version (#3113).
    return eventResults.jobs.flat();
  };

  it('writes a re-rating of the league with the scores of a Game a rating window may hold', async () => {
    expect(await jobsWritten({ inRatingWindow: true })).toEqual([expect.objectContaining({ type: BackgroundJobType.RATE_LEAGUE_PLAYERS, payload: { sportLeagueId: 'league-1' } })]);
  });

  it('writes no re-rating with the scores of a Game still being played', async () => {
    expect(await jobsWritten({})).toEqual([]);
  });

  it('writes no leaderboard job with the scores of a Game a running contest scores: the event\'s new results version moves a Clutch Card\'s live board on its next read (#3114)', async () => {
    expect(await jobsWritten({ contestComposites: ['profile-1'] })).toEqual([]);
  });
});

describe('GamePlayerScoreService.scoreGames for a Game\'s first box score read since its final', () => {
  const NOW = new Date('2026-12-06T22:00:00.000Z');

  it('marks the Game final with its scores, at the scoring\'s time', async () => {
    const { service, writes, markedFinal } = scorerOver({ now: () => NOW });

    await service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] });

    expect(writes).toEqual([expect.objectContaining({ rows: [expect.objectContaining({ participantId: 'player-1' })] })]);
    expect(markedFinal).toEqual([{ ids: ['game-1'], at: NOW }]);
  });

  it('still marks a Game with no composite to score it under final, and never one of another league', async () => {
    const { service, writes, markedFinal } = scorerOver({
      games: [{ ...GAME, leagueScoringProfileId: null }, { ...GAME, sportEventRoundMatchGameId: 'game-other', sportLeagueId: 'league-2' }], statRows: () => [], now: () => NOW,
    });

    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1', 'game-other'], finalBoxScoreGameIds: ['game-1', 'game-other'] }))
      .resolves.toEqual({ gamesScored: 0, rowsWritten: 0 });
    expect(writes.flatMap((write) => write.rows)).toEqual([]);
    expect(markedFinal).toEqual([{ ids: ['game-1'], at: NOW }]);
  });
});

describe('GamePlayerScoreService.scoreGames over scores already stored', () => {
  const storedRow: GamePlayerScoreRow = { sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', participantId: 'player-1', platformScoringProfileId: 'profile-1', value: 6 };
  const scoringOver = (stored: GamePlayerScoreRow, game: Partial<TestGame> = { inRatingWindow: true, contestComposites: ['profile-1'] }) => (
    scorerOver({ games: [{ ...GAME, ...game }], stored: [stored], statRows: () => [statRow(3)] })
  );

  it('writes nothing, queues no rebuild or rating and leaves the event\'s results version when the Game already holds the same scores', async () => {
    const { service, writes, eventResults } = scoringOver(storedRow);
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 0 });
    expect(writes).toEqual([]);
    expect(eventResults.marked).toEqual([]);
  });

  it('writes the same scores again, with their follow-ups, when the Game is newly read final, so the mark commits', async () => {
    const { service, markedFinal, eventResults } = scoringOver(storedRow);
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(markedFinal.map(({ ids }) => ids)).toEqual([['game-1']]);
    expect(eventResults.jobs.flat().length).toBeGreaterThan(0);
  });

  it('writes nothing when the Game named final was already marked and its scores are the same', async () => {
    const { service, writes, markedFinal } = scoringOver(storedRow, { finalBoxScoreRead: true });
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 0 });
    expect([writes, markedFinal]).toEqual([[], []]);
  });

  it('writes the scores when a stored value differs', async () => {
    const { service, writes } = scoringOver({ ...storedRow, value: 4 });
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(writes.map((write) => write.rows)).toEqual([[expect.objectContaining({ value: 6 })]]);
  });
});
