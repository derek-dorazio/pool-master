/**
 * Prisma adapter for the player rating job (#2028): a league's rating settings, its as-of slot,
 * its current Season's roster rows, its completed Games of the current and last Season with their
 * teams, those Games' box score state under the composite, and the ratings written back to the
 * roster rows. Every read is one or two statements, however many teams and players.
 */

import type { PrismaClient } from '@prisma/client';
import type { PlayerRatingRepository, RatingGameScores, RatingLeague, RatingRosterRow, RatingWindowGame, RatingWrite } from '@poolmaster/shared/db';
import { MatchStatus, ParticipantType, SeasonSlotStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { backgroundJobsInsert } from './prisma-background-job-repository';

export class PrismaPlayerRatingRepository implements PlayerRatingRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findLeague(sportLeagueId: string): Promise<RatingLeague | null> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: {
        id: true,
        currentSeasonId: true,
        platformScoringProfileId: true,
        platformRatingProfile: { select: { gamesCounted: true, lowestDropped: true, baselineFillPercent: true } },
        selectedProviderMapping: { select: { providerLeague: { select: { provider: { select: { code: true } } } } } },
      },
    });
    if (league === null) return null;
    return {
      sportLeagueId: league.id,
      currentSeasonId: league.currentSeasonId,
      platformScoringProfileId: league.platformScoringProfileId,
      ratingProfile: league.platformRatingProfile,
      providerCode: league.selectedProviderMapping?.providerLeague.provider.code ?? null,
    };
  }

  async findAsOfSeasonSlotId(sportLeagueId: string): Promise<string | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findFirst({
      where: { sportLeagueId, status: SeasonSlotStatus.COMPLETED, isTestData: false },
      select: { id: true },
      orderBy: [{ startsAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    });
    return slot?.id ?? null;
  }

  async findRosterRows(sportLeagueSeasonId: string): Promise<RatingRosterRow[]> {
    const rows = await this.prisma.sportLeagueSeasonParticipantTeam.findMany({
      where: { sportLeagueSeasonId },
      select: {
        id: true,
        participantId: true,
        teamParticipantId: true,
        rating: true,
        ratingAsOfSeasonSlotId: true,
        team: { select: { name: true } },
        position: { select: { baselineRating: true } },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({
      rosterRowId: row.id,
      participantId: row.participantId,
      teamParticipantId: row.teamParticipantId,
      teamName: row.team.name,
      baselineRating: row.position.baselineRating,
      rating: row.rating,
      ratingAsOfSeasonSlotId: row.ratingAsOfSeasonSlotId,
    }));
  }

  async findWindowGames(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWindowGame[]> {
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId },
      select: { id: true, championshipYear: true },
      orderBy: { championshipYear: 'desc' },
    });
    const current = seasons.findIndex((season) => season.id === sportLeagueSeasonId);
    const seasonIds = current === -1 ? [] : seasons.slice(current, current + 2).map((season) => season.id);
    if (seasonIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: MatchStatus.COMPLETED,
        eventSlot: { seasonSlot: { sportLeagueId, sportLeagueSeasonId: { in: seasonIds }, status: SeasonSlotStatus.COMPLETED, isTestData: false } },
      },
      select: {
        id: true,
        sportEventId: true,
        match: { select: { sides: { select: { sportEventParticipant: { select: { participant: { select: { id: true, participantType: true } } } } } } } },
      },
      // Newest first: by the slot's start, then the Game's own date; a full tie by id, so a window never depends on read order.
      orderBy: [
        { eventSlot: { seasonSlot: { startsAt: { sort: 'desc', nulls: 'last' } } } },
        { scheduledDate: { sort: 'desc', nulls: 'last' } },
        { id: 'asc' },
      ],
    });
    return games.map((game) => ({
      sportEventRoundMatchGameId: game.id,
      sportEventId: game.sportEventId,
      teamParticipantIds: game.match.sides
        .flatMap((side) => (side.sportEventParticipant === null ? [] : [side.sportEventParticipant.participant]))
        .filter((participant) => participant.participantType === ParticipantType.TEAM)
        .map((participant) => participant.id),
    }));
  }

  async findGameScores(sportEventRoundMatchGameIds: readonly string[], platformScoringProfileId: string): Promise<RatingGameScores> {
    const ids = [...sportEventRoundMatchGameIds];
    const [withStats, scores] = await Promise.all([
      this.prisma.sportEventRoundMatchGamePlayerStat.findMany({
        where: { sportEventRoundMatchGameId: { in: ids } },
        select: { sportEventRoundMatchGameId: true },
        distinct: ['sportEventRoundMatchGameId'],
      }),
      this.prisma.sportEventRoundMatchGamePlayerScore.findMany({
        where: { sportEventRoundMatchGameId: { in: ids }, platformScoringProfileId },
        select: { sportEventRoundMatchGameId: true, participantId: true, value: true },
      }),
    ]);
    const scoreByGameAndPlayer = new Map<string, Map<string, number>>();
    for (const score of scores) {
      const players = scoreByGameAndPlayer.get(score.sportEventRoundMatchGameId) ?? new Map<string, number>();
      players.set(score.participantId, score.value);
      scoreByGameAndPlayer.set(score.sportEventRoundMatchGameId, players);
    }
    return {
      gameIdsWithStats: new Set(withStats.map((row) => row.sportEventRoundMatchGameId)),
      gameIdsScored: new Set(scoreByGameAndPlayer.keys()),
      scoreByGameAndPlayer,
    };
  }

  async writeRatings(input: { writes: readonly RatingWrite[]; ratingAsOfSeasonSlotId: string | null; ratedAt: Date; jobs: readonly BackgroundJobRequest[] }): Promise<void> {
    if (input.writes.length === 0 && input.jobs.length === 0) return;
    // Rows sharing a rating go in one statement: a league's many players who did not play share 0.
    const idsByRating = new Map<number, string[]>();
    for (const write of input.writes) idsByRating.set(write.rating, [...(idsByRating.get(write.rating) ?? []), write.rosterRowId]);
    await this.prisma.$transaction([...idsByRating].map(([rating, ids]) =>
      // poolmaster-allow-query-in-loop: one statement per distinct rating, in one transaction; a batch of different values per row needs raw SQL, which Derek ruled out
      this.prisma.sportLeagueSeasonParticipantTeam.updateMany({
        where: { id: { in: ids } },
        data: { rating, ratingAsOfSeasonSlotId: input.ratingAsOfSeasonSlotId, ratedAt: input.ratedAt },
      })).concat(input.jobs.length === 0 ? [] : [backgroundJobsInsert(this.prisma, input.jobs)]));
  }

  async findFieldRatings(sportEventId: string, participantIds: readonly string[]): Promise<Map<string, number>> {
    if (participantIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonParticipantTeam.findMany({
      where: { participantId: { in: [...participantIds] }, rating: { not: null }, season: { sportEvents: { some: { id: sportEventId } } } },
      select: { participantId: true, rating: true },
    });
    return new Map(rows.flatMap((row) => (row.rating === null ? [] : [[row.participantId, row.rating] as const])));
  }
}
