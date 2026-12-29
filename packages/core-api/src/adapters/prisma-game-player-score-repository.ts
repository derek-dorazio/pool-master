/**
 * Prisma adapter for players' composite scores (#2027): a Game's player score rows
 * (`sport_event_round_match_game_player_scores`), the player scores owner's one table.
 */

import { Prisma } from '@prisma/client';
import type { ClientFor } from '../composition/model-owners';
import type { GamePlayerScoreRepository, GamePlayerScoreRow, RatingGameScores, CompositeScoreSum, CoveredGames } from '@poolmaster/shared/db';
import { mayFailOnConstraint } from '../core/unit-of-work';
import { coveredGamesWhere } from './match-status';

export class PrismaGamePlayerScoreRepository implements GamePlayerScoreRepository {
  constructor(private readonly prisma: ClientFor<'playerScores'>) {}

  async findScoresUnder(platformScoringProfileId: string, sportEventRoundMatchGameIds: readonly string[]): Promise<RatingGameScores> {
    const scoreByGameAndPlayer = new Map<string, Map<string, number>>();
    if (sportEventRoundMatchGameIds.length === 0) return { gameIdsScored: new Set(), scoreByGameAndPlayer };
    const scores = await this.prisma.sportEventRoundMatchGamePlayerScore.findMany({
      where: { sportEventRoundMatchGameId: { in: [...sportEventRoundMatchGameIds] }, platformScoringProfileId },
      select: { sportEventRoundMatchGameId: true, participantId: true, value: true },
    });
    for (const score of scores) {
      const players = scoreByGameAndPlayer.get(score.sportEventRoundMatchGameId) ?? new Map<string, number>();
      scoreByGameAndPlayer.set(score.sportEventRoundMatchGameId, players.set(score.participantId, score.value));
    }
    return { gameIdsScored: new Set(scoreByGameAndPlayer.keys()), scoreByGameAndPlayer };
  }

  async sumScores(platformScoringProfileId: string, games: CoveredGames, participantIds: readonly string[]): Promise<CompositeScoreSum[]> {
    if (participantIds.length === 0 || games.seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGamePlayerScore.groupBy({
      by: ['participantId'],
      where: { platformScoringProfileId, participantId: { in: [...new Set(participantIds)] }, game: coveredGamesWhere(games) },
      _sum: { value: true },
      _count: { _all: true },
      _max: { updatedAt: true },
    });
    return rows.map((row) => ({
      participantId: row.participantId,
      total: row._sum.value ?? 0,
      gameCount: row._count._all,
      // A group holds at least one row, so its latest write is set.
      asOf: row._max.updatedAt ?? new Date(0),
    }));
  }

  async findGameScores(games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[]): Promise<GamePlayerScoreRow[]> {
    const scored = games.filter((game) => game.platformScoringProfileIds.length > 0);
    if (scored.length === 0) return [];
    return this.prisma.sportEventRoundMatchGamePlayerScore.findMany({
      where: { OR: scored.map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, platformScoringProfileId: { in: [...game.platformScoringProfileIds] } })) },
      select: { sportEventRoundMatchId: true, sportEventRoundMatchGameId: true, participantId: true, platformScoringProfileId: true, value: true },
    });
  }

  async replaceGameScores(input: {
    sportLeagueId: string;
    games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[];
    rows: readonly GamePlayerScoreRow[];
  }): Promise<boolean> {
    const games = input.games.filter((game) => game.platformScoringProfileIds.length > 0);
    if (games.length === 0) return true;
    try {
      await mayFailOnConstraint(() => this.prisma.$transaction([
        this.prisma.sportEventRoundMatchGamePlayerScore.deleteMany({
          where: { OR: games.map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, platformScoringProfileId: { in: [...game.platformScoringProfileIds] } })) },
        }),
        this.prisma.sportEventRoundMatchGamePlayerScore.createMany({ data: input.rows.map((row) => ({ sportLeagueId: input.sportLeagueId, ...row })) }),
      ]));
      return true;
    } catch (error) {
      // P2002: a scoring of the same Games alongside this one committed its rows after this delete read.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }
}
