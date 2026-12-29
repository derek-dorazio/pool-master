import { unexercised } from '../../support/unexercised';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { BackgroundJobType, SportStat } from '@poolmaster/shared/domain';
import type { GamePlayerScoreRepository, GamePlayerStatRepository } from '@poolmaster/shared/db';
import { GamePlayerScoreService } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_SCOPE_LOCKS } from '../../support/in-memory-sport-events';

const GAME = { sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchId: 'match-1', sportLeagueId: 'league-1', platformScoringProfileIds: ['profile-1'], inRatingWindow: false, sportEventId: 'event-1', contestScored: false, finalBoxScoreRead: false };

/** A score store whose write is refused by a scoring alongside for its first `conflicts` tries. */
function scoresRefusing(conflicts: number) {
  let refusals = conflicts;
  const writes: unknown[] = [];
  const scores: GamePlayerScoreRepository = {
    findCompositeTotals: async () => [],
    findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
    findScoringGames: async () => [GAME],
    findGameScores: async () => [],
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
      return [{ id: 'stat-row-1', sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat: SportStat.GOALS, value: goals }];
    },
  };
}

describe('GamePlayerScoreService.scoreGames when another scoring of the same Game writes first', () => {
  it('reads the stats again and writes the scores from the newer read', async () => {
    const { scores, writes } = scoresRefusing(1);
    const counts = await calledVia(new GamePlayerScoreService({ now: () => new Date(), scores, stats: statsGrowing(), ...UNCONTENDED_SCOPE_LOCKS, eventResults: testEventResults() }), viaJobHandler).scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] });
    expect(counts).toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(writes).toEqual([
      [expect.objectContaining({ participantId: 'player-1', value: 2 })],
      [expect.objectContaining({ participantId: 'player-1', value: 4 })],
    ]);
  });

  it('fails with a conflict, leaving the job retry to score again, when the second write is refused too', async () => {
    const { scores, writes } = scoresRefusing(2);
    await expect(calledVia(new GamePlayerScoreService({ now: () => new Date(), scores, stats: statsGrowing(), ...UNCONTENDED_SCOPE_LOCKS, eventResults: testEventResults() }), viaJobHandler).scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] }))
      .rejects.toMatchObject({ name: 'GamePlayerScoreConflictError' });
    expect(writes).toHaveLength(2);
  });
});

describe('GamePlayerScoreService.scoreGames over the Games it is asked for', () => {
  it('scores no Game of another league and no Game with no composite, and writes nothing', async () => {
    const writes: unknown[] = [];
    const scores: GamePlayerScoreRepository = {
      findCompositeTotals: async () => [],
      findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
    findScoringGames: async () => [{ ...GAME, sportLeagueId: 'league-2' }, { ...GAME, sportEventRoundMatchGameId: 'game-2', platformScoringProfileIds: [] }],
      findGameScores: async () => [],
      findProfileWeights: async () => new Map(),
      replaceGameScores: async (input) => { writes.push(input); return true; },
    };
    const service = calledVia(new GamePlayerScoreService({ now: () => new Date(), scores, stats: { findGameStats: async () => [] }, ...UNCONTENDED_SCOPE_LOCKS, eventResults: testEventResults() }), viaJobHandler);

    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1', 'game-2'] })).resolves.toEqual({ gamesScored: 0, rowsWritten: 0 });
    expect(writes).toEqual([]);
  });

  it('sums each player\'s stats in a Game, scores 0 under a profile with no weights, and writes no row for a Game with no stats', async () => {
    let written: unknown[] = [];
    const scores: GamePlayerScoreRepository = {
      findCompositeTotals: async () => [],
      findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
    findScoringGames: async () => [
        { ...GAME, platformScoringProfileIds: ['profile-1', 'profile-empty'] },
        { ...GAME, sportEventRoundMatchGameId: 'game-quiet', platformScoringProfileIds: ['profile-1'] },
      ],
      findGameScores: async () => [],
      findProfileWeights: async () => new Map([['profile-1', [{ stat: SportStat.GOALS, points: 2, perUnits: 1 }, { stat: SportStat.ASSISTS, points: 1, perUnits: 1 }]]]),
      replaceGameScores: async (input) => { written = [...input.rows]; return true; },
    };
    const stat = (stat: SportStat, value: number) => ({ id: 'stat-row-1', sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat, value });
    const service = calledVia(new GamePlayerScoreService({ now: () => new Date(), scores, stats: { findGameStats: async () => [stat(SportStat.GOALS, 1), stat(SportStat.ASSISTS, 3)] }, ...UNCONTENDED_SCOPE_LOCKS, eventResults: testEventResults() }), viaJobHandler);

    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1', 'game-quiet'] })).resolves.toEqual({ gamesScored: 2, rowsWritten: 2 });
    expect(written).toEqual([
      expect.objectContaining({ sportEventRoundMatchGameId: 'game-1', platformScoringProfileId: 'profile-1', value: 5 }),
      expect.objectContaining({ sportEventRoundMatchGameId: 'game-1', platformScoringProfileId: 'profile-empty', value: 0 }),
    ]);
  });
});


describe('GamePlayerScoreService.scoreGames and the league\'s ratings', () => {
  const oneGoal = { findGameStats: async () => [{ id: 'stat-row-1', sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat: SportStat.GOALS, value: 1 }] };
  const jobsWritten = async (inRatingWindow: boolean, contestScored = false) => {
    const eventResults = testEventResults();
    const scores: GamePlayerScoreRepository = {
      findCompositeTotals: async () => [],
      findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
    findScoringGames: async () => [{ ...GAME, inRatingWindow, contestScored }],
      findGameScores: async () => [],
      findProfileWeights: async () => new Map([['profile-1', [{ stat: SportStat.GOALS, points: 2, perUnits: 1 }]]]),
      replaceGameScores: async () => true,
    };
    await calledVia(new GamePlayerScoreService({ now: () => new Date(), scores, stats: oneGoal, ...UNCONTENDED_SCOPE_LOCKS, eventResults }), viaJobHandler).scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] });
    // The scores' follow-ups are the results step's, written with the event's new results version (#3113).
    return eventResults.jobs.flat();
  };

  it('writes a re-rating of the league with the scores of a Game a rating window may hold', async () => {
    expect(await jobsWritten(true)).toEqual([expect.objectContaining({ type: BackgroundJobType.RATE_LEAGUE_PLAYERS, payload: { sportLeagueId: 'league-1' } })]);
  });

  it('writes no re-rating with the scores of a Game still being played', async () => {
    expect(await jobsWritten(false)).toEqual([]);
  });

  it('writes no leaderboard job with the scores of a Game a running contest scores: the event\'s new results version moves a Clutch Card\'s live board on its next read (#3114)', async () => {
    expect(await jobsWritten(false, true)).toEqual([]);
  });
});

describe('GamePlayerScoreService.scoreGames for a Game\'s first box score read since its final', () => {
  const NOW = new Date('2026-12-06T22:00:00.000Z');

  it('marks the Game final in the same write as its scores, at the scoring\'s time', async () => {
    const writes: Array<Parameters<GamePlayerScoreRepository['replaceGameScores']>[0]> = [];
    const scores: GamePlayerScoreRepository = {
      findCompositeTotals: async () => [],
      findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
      findScoringGames: async () => [GAME],
      findGameScores: async () => [],
      findProfileWeights: async () => new Map([['profile-1', [{ stat: SportStat.GOALS, points: 2, perUnits: 1 }]]]),
      replaceGameScores: async (input) => { writes.push(input); return true; },
    };
    const service = calledVia(new GamePlayerScoreService({ scores, stats: statsGrowing(), ...UNCONTENDED_SCOPE_LOCKS, eventResults: testEventResults(), now: () => NOW }), viaJobHandler);

    await service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] });

    expect(writes).toEqual([expect.objectContaining({ finalBoxScoreGameIds: ['game-1'], scoredAt: NOW, rows: [expect.objectContaining({ participantId: 'player-1' })] })]);
  });

  it('still marks a Game with no composite to score it under final, and never one of another league', async () => {
    const writes: Array<Parameters<GamePlayerScoreRepository['replaceGameScores']>[0]> = [];
    const scores: GamePlayerScoreRepository = {
      findCompositeTotals: async () => [],
      findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
      findScoringGames: async () => [{ ...GAME, platformScoringProfileIds: [] }, { ...GAME, sportEventRoundMatchGameId: 'game-other', sportLeagueId: 'league-2' }],
      findGameScores: async () => [],
      findProfileWeights: async () => new Map(),
      replaceGameScores: async (input) => { writes.push(input); return true; },
    };
    const service = calledVia(new GamePlayerScoreService({ scores, stats: { findGameStats: async () => [] }, ...UNCONTENDED_SCOPE_LOCKS, eventResults: testEventResults(), now: () => NOW }), viaJobHandler);

    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1', 'game-other'], finalBoxScoreGameIds: ['game-1', 'game-other'] }))
      .resolves.toEqual({ gamesScored: 0, rowsWritten: 0 });
    expect(writes).toEqual([{ sportLeagueId: 'league-1', games: [], rows: [], finalBoxScoreGameIds: ['game-1'], scoredAt: NOW }]);
  });
});

describe('GamePlayerScoreService.scoreGames over scores already stored', () => {
  const stats: Pick<GamePlayerStatRepository, 'findGameStats'> = {
    findGameStats: async () => [{ id: 'stat-row-1', sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat: SportStat.GOALS, value: 3 }],
  };
  const storedRow = { sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: 'game-1', participantId: 'player-1', platformScoringProfileId: 'profile-1', value: 6 };
  const scoringOver = (stored: typeof storedRow[], game: typeof GAME = { ...GAME, inRatingWindow: true, contestScored: true }) => {
    const writes: Array<Parameters<GamePlayerScoreRepository['replaceGameScores']>[0]> = [];
    const scores: GamePlayerScoreRepository = {
      findCompositeTotals: async () => [],
      findScoresUnder: unexercised('GamePlayerScoreRepository.findScoresUnder'),
      findScoringGames: async () => [game],
      findGameScores: async () => stored,
      findProfileWeights: async () => new Map([['profile-1', [{ stat: SportStat.GOALS, points: 2, perUnits: 1 }]]]),
      replaceGameScores: async (input) => { writes.push(input); return true; },
    };
    const eventResults = testEventResults();
    return { service: calledVia(new GamePlayerScoreService({ now: () => new Date(), scores, stats, ...UNCONTENDED_SCOPE_LOCKS, eventResults }), viaJobHandler), writes, eventResults };
  };

  it('writes nothing, queues no rebuild or rating and leaves the event\'s results version when the Game already holds the same scores', async () => {
    const { service, writes, eventResults } = scoringOver([storedRow]);
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 0 });
    expect(writes).toEqual([]);
    expect(eventResults.marked).toEqual([]);
  });

  it('writes the same scores again, with their follow-ups, when the Game is newly read final, so the mark commits', async () => {
    const { service, writes, eventResults } = scoringOver([storedRow]);
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(writes.map((write) => write.finalBoxScoreGameIds)).toEqual([['game-1']]);
    expect(eventResults.jobs.flat().length).toBeGreaterThan(0);
  });

  it('writes nothing when the Game named final was already marked and its scores are the same', async () => {
    const { service, writes } = scoringOver([storedRow], { ...GAME, finalBoxScoreRead: true });
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 0 });
    expect(writes).toEqual([]);
  });

  it('writes the scores when a stored value differs', async () => {
    const { service, writes } = scoringOver([{ ...storedRow, value: 4 }]);
    await expect(service.scoreGames({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-1'] })).resolves.toEqual({ gamesScored: 1, rowsWritten: 1 });
    expect(writes.map((write) => write.rows)).toEqual([[expect.objectContaining({ value: 6 })]]);
  });
});
