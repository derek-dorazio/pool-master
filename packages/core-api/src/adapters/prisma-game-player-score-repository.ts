/**
 * Prisma adapter for the composite score writer's port (#2027): the Games to score with their
 * profiles, the profiles' weights, and a Game's player score rows
 * (`sport_event_round_match_game_player_scores`).
 */

import { Prisma } from '@prisma/client';
import type { CompositeTotal, GamePlayerScoreRepository, GamePlayerScoreRow, RatingGameScores, ScoringGame, ScoringProfileWeight } from '@poolmaster/shared/db';
import { SeasonSlotStatus, type SportStat, UNFINISHED_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { updateGamesWhere } from './match-status';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { RepositoryClient } from '../core/repository-client';
import { STATED_STAT } from './prisma-stated-stats';

/** A contest still running names its composite: it has not gone final. */
const SCORING_CONTEST_STATUSES = UNFINISHED_CONTEST_STATUSES;

export class PrismaGamePlayerScoreRepository implements GamePlayerScoreRepository {
  constructor(private readonly prisma: RepositoryClient) {}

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

  async findCompositeTotals(input: { contestId: string; sportEventId: string; participantIds: readonly string[] }): Promise<CompositeTotal[]> {
    if (input.participantIds.length === 0) return [];
    const contest = await this.prisma.contest.findUnique({
      where: { id: input.contestId },
      select: {
        platformScoringProfileId: true,
        seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } },
        platformScoringProfile: { select: { weights: { select: { stat: true, points: true, perUnits: true }, orderBy: { orderIndex: 'asc' } } } },
      },
    });
    // A contest scored by a profile reads that profile's weights; one with no profile has no totals.
    if (contest?.platformScoringProfileId == null || contest.platformScoringProfile === null || contest.seasonSlots.length === 0) return [];
    const participantId = { in: [...new Set(input.participantIds)] };
    const weights = contest.platformScoringProfile.weights;
    const game = {
      sportEventId: input.sportEventId,
      eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: contest.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId) } },
    };
    const [totals, stats] = await Promise.all([
      this.prisma.sportEventRoundMatchGamePlayerScore.groupBy({
        by: ['participantId'],
        where: { platformScoringProfileId: contest.platformScoringProfileId, participantId, game },
        _sum: { value: true },
        _count: { _all: true },
        _max: { updatedAt: true },
      }),
      // The stat line: each stat the profile weights, its stored values of the same Games summed.
      this.prisma.sportEventRoundMatchGamePlayerStat.groupBy({
        by: ['participantId', 'stat'],
        where: { participantId, game, stat: { in: weights.map((weight) => weight.stat) }, ...STATED_STAT },
        _sum: { value: true },
      }),
    ]);
    const statsByParticipant = new Map<string, Map<SportStat, number>>();
    for (const group of stats) {
      const line = statsByParticipant.get(group.participantId) ?? new Map<SportStat, number>();
      line.set(group.stat, group._sum.value ?? 0);
      statsByParticipant.set(group.participantId, line);
    }
    return totals.map((row) => ({
      participantId: row.participantId,
      total: row._sum.value ?? 0,
      gameCount: row._count._all,
      // A group holds at least one row, so its latest write is set.
      asOf: row._max.updatedAt ?? new Date(0),
      // In the profile's order: each weight the player has stored stats for.
      stats: weights.flatMap((weight) => {
        const value = statsByParticipant.get(row.participantId)?.get(weight.stat);
        return value === undefined ? [] : [{ weight, value }];
      }),
    }));
  }

  async findScoringGames(sportEventRoundMatchGameIds: readonly string[]): Promise<ScoringGame[]> {
    if (sportEventRoundMatchGameIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { id: { in: [...sportEventRoundMatchGameIds] } },
      select: {
        id: true,
        sportEventId: true,
        sportEventRoundMatchId: true,
        finalBoxScoreAt: true,
        eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { status: true, isTestData: true } } } },
        match: { select: { sportEvent: { select: { sportLeague: { select: { id: true, platformScoringProfileId: true } } } } } },
      },
    });
    const seasonSlotIds = [...new Set(games.map((game) => game.eventSlot.sportLeagueSeasonCompetitionSlotId))];
    const covering = seasonSlotIds.length === 0 ? [] : await this.prisma.contestSeasonSlot.findMany({
      where: {
        sportLeagueSeasonCompetitionSlotId: { in: seasonSlotIds },
        contest: { status: { in: [...SCORING_CONTEST_STATUSES] }, platformScoringProfileId: { not: null } },
      },
      select: { sportLeagueSeasonCompetitionSlotId: true, contest: { select: { platformScoringProfileId: true } } },
    });
    const profilesBySlot = new Map<string, Set<string>>();
    for (const row of covering) {
      const profileId = row.contest.platformScoringProfileId;
      if (profileId === null) continue;
      const profiles = profilesBySlot.get(row.sportLeagueSeasonCompetitionSlotId) ?? new Set<string>();
      profiles.add(profileId);
      profilesBySlot.set(row.sportLeagueSeasonCompetitionSlotId, profiles);
    }
    return games.map((game) => {
      const league = game.match.sportEvent.sportLeague;
      const profiles = new Set(profilesBySlot.get(game.eventSlot.sportLeagueSeasonCompetitionSlotId) ?? []);
      if (league.platformScoringProfileId !== null) profiles.add(league.platformScoringProfileId);
      return {
        sportEventRoundMatchGameId: game.id,
        sportEventRoundMatchId: game.sportEventRoundMatchId,
        sportLeagueId: league.id,
        platformScoringProfileIds: [...profiles].sort(),
        inRatingWindow: game.eventSlot.seasonSlot.status === SeasonSlotStatus.COMPLETED && !game.eventSlot.seasonSlot.isTestData,
        sportEventId: game.sportEventId,
        contestScored: profilesBySlot.has(game.eventSlot.sportLeagueSeasonCompetitionSlotId),
        finalBoxScoreRead: game.finalBoxScoreAt !== null,
      };
    });
  }

  async findGameScores(games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[]): Promise<GamePlayerScoreRow[]> {
    const scored = games.filter((game) => game.platformScoringProfileIds.length > 0);
    if (scored.length === 0) return [];
    return this.prisma.sportEventRoundMatchGamePlayerScore.findMany({
      where: { OR: scored.map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, platformScoringProfileId: { in: [...game.platformScoringProfileIds] } })) },
      select: { sportEventRoundMatchId: true, sportEventRoundMatchGameId: true, participantId: true, platformScoringProfileId: true, value: true },
    });
  }

  async findProfileWeights(platformScoringProfileIds: readonly string[]): Promise<Map<string, ScoringProfileWeight[]>> {
    if (platformScoringProfileIds.length === 0) return new Map();
    const rows = await this.prisma.platformScoringProfileWeight.findMany({
      where: { platformScoringProfileId: { in: [...platformScoringProfileIds] } },
      select: { platformScoringProfileId: true, stat: true, points: true, perUnits: true },
      orderBy: [{ platformScoringProfileId: 'asc' }, { orderIndex: 'asc' }],
    });
    const byProfile = new Map<string, ScoringProfileWeight[]>();
    for (const row of rows) {
      byProfile.set(row.platformScoringProfileId, [...(byProfile.get(row.platformScoringProfileId) ?? []), { stat: row.stat, points: row.points, perUnits: row.perUnits }]);
    }
    return byProfile;
  }

  async replaceGameScores(input: {
    sportLeagueId: string;
    games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[];
    rows: readonly GamePlayerScoreRow[];
    finalBoxScoreGameIds?: readonly string[];
    scoredAt: Date;
  }): Promise<boolean> {
    const games = input.games.filter((game) => game.platformScoringProfileIds.length > 0);
    const finalGameIds = input.finalBoxScoreGameIds ?? [];
    if (games.length === 0 && finalGameIds.length === 0) return true;
    try {
      await mayFailOnConstraint(() => this.prisma.$transaction([
        ...(games.length === 0 ? [] : [
          this.prisma.sportEventRoundMatchGamePlayerScore.deleteMany({
            where: { OR: games.map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, platformScoringProfileId: { in: [...game.platformScoringProfileIds] } })) },
          }),
          this.prisma.sportEventRoundMatchGamePlayerScore.createMany({ data: input.rows.map((row) => ({ sportLeagueId: input.sportLeagueId, ...row })) }),
        ]),
        ...(finalGameIds.length === 0 ? [] : [this.markFinalBoxScores(finalGameIds, input.scoredAt)]),
      ]));
      return true;
    } catch (error) {
      // P2002: a scoring of the same Games alongside this one committed its rows after this delete read.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }

  /** Marks the Games' final box score read, once (#2670): a Game already marked keeps its first final read's time. */
  private markFinalBoxScores(sportEventRoundMatchGameIds: readonly string[], at: Date) {
    return updateGamesWhere(this.prisma, { id: { in: [...sportEventRoundMatchGameIds] }, finalBoxScoreAt: null }, { finalBoxScoreAt: at });
  }
}
