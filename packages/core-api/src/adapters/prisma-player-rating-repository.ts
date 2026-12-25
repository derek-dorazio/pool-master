/**
 * Prisma adapter for the player rating job (#2028): a league's rating settings, its as-of slot,
 * its current Season's roster rows, its completed Games of the current and last Season with their
 * team sides and the side each player played on, those Games' scores under the composite, and
 * the ratings written back to the roster rows. Every read is at most three statements, however
 * many teams, players and Games.
 */

import { PrismaSlotProviderMatchType } from '@prisma/client';
import type { PlayerRatingRepository, RatingGameScores, RatingLeague, RatingRosterRow, RatingWeekSlot, RatingWindowHistory, RatingWrite } from '@poolmaster/shared/db';
import { ProviderSyncKind, MatchStatus, ParticipantType, ratingWindowSeasonIds, SeasonSlotStatus, type BackgroundJobRequest, NOT_OVER_SEASON_SLOT_STATUSES } from '@poolmaster/shared/domain';
import { backgroundJobsInsert } from './prisma-background-job-repository';
import type { RowLocks } from './row-locks';
import { calendarWeekOf } from './prisma-slot-provider-place';
import type { RepositoryClient } from '../core/repository-client';
import { STATED_STAT } from './prisma-stated-stats';
import { kindMappingIdOf, kindMappingOf, kindSyncSelect } from './prisma-sync-provider';

export class PrismaPlayerRatingRepository implements PlayerRatingRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findLeague(sportLeagueId: string): Promise<RatingLeague | null> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: {
        id: true,
        currentSeasonId: true,
        platformScoringProfileId: true,
        platformRatingProfile: { select: { gamesCounted: true, lowestDropped: true, baselineFillPercent: true } },
        // Ratings are worked out from box scores (#3288): the box score sync's provider.
        syncProviders: kindSyncSelect(ProviderSyncKind.BOX_SCORES, { providerLeague: { select: { provider: { select: { code: true, syncStart: true } } } } }),
      },
    });
    if (league === null) return null;
    return {
      sportLeagueId: league.id,
      currentSeasonId: league.currentSeasonId,
      platformScoringProfileId: league.platformScoringProfileId,
      ratingProfile: league.platformRatingProfile,
      providerCode: kindMappingOf(league.syncProviders)?.providerLeague.provider.code ?? null,
      providerSyncStart: kindMappingOf(league.syncProviders)?.providerLeague.provider.syncStart ?? null,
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
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      // Only a player a field picks is rated: the roster holds the others too (#3715).
      where: { sportLeagueSeasonId, position: { isFieldEligible: true } },
      select: {
        id: true,
        participantId: true,
        // The team they play for, through its row in the Season (#2337).
        seasonTeam: { select: { participantId: true } },
        rating: true,
        ratingAsOfSeasonSlotId: true,
        position: { select: { baselineRating: true } },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({
      rosterRowId: row.id,
      participantId: row.participantId,
      teamId: row.seasonTeam.participantId,
      baselineRating: row.position.baselineRating,
      rating: row.rating,
      ratingAsOfSeasonSlotId: row.ratingAsOfSeasonSlotId,
    }));
  }

  async findWindowGames(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWindowHistory> {
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId },
      select: { id: true, championshipYear: true },
      orderBy: { championshipYear: 'desc' },
    });
    const seasonIds = ratingWindowSeasonIds(seasons, sportLeagueSeasonId);
    if (seasonIds.length === 0) return { games: [], playerSides: [] };
    const windowGame = {
      status: MatchStatus.COMPLETED,
      eventSlot: { seasonSlot: { sportLeagueId, sportLeagueSeasonId: { in: seasonIds }, status: SeasonSlotStatus.COMPLETED, isTestData: false } },
    };
    const [games, playerSides] = await Promise.all([
      this.prisma.sportEventRoundMatchGame.findMany({
        where: windowGame,
        select: {
          id: true,
          sportEventId: true,
          match: { select: { sides: { select: { id: true, sportEventParticipant: { select: { participant: { select: { id: true, participantType: true } } } } } } } },
        },
        // Newest first: by the slot's start, then the Game's kickoff (#2947): its Match's, which is
        // Game 1's (`gameKickoffOf`), and a series' later Games after its Game 1; a full tie by id,
        // so a window never depends on read order. Game 1's own column is never read: a seated
        // bracket leaves it null and a moved kickoff leaves it stale.
        orderBy: [
          { eventSlot: { seasonSlot: { startsAt: { sort: 'desc', nulls: 'last' } } } },
          { match: { scheduledDate: { sort: 'desc', nulls: 'last' } } },
          { gameNumber: 'desc' },
          { id: 'asc' },
        ],
      }),
      // One row per player and Game, whatever the number of stats: a player's rows share one side.
      // Only stated stats: a player whose only row is emptied has no stat in the Game.
      this.prisma.sportEventRoundMatchGamePlayerStat.groupBy({
        by: ['sportEventRoundMatchGameId', 'participantId', 'sportEventRoundMatchSideId'],
        where: { sportLeagueId, game: windowGame, ...STATED_STAT },
        orderBy: [{ sportEventRoundMatchGameId: 'asc' }, { participantId: 'asc' }],
      }),
    ]);
    return {
      games: games.map((game) => ({
        sportEventRoundMatchGameId: game.id,
        sportEventId: game.sportEventId,
        sides: game.match.sides.flatMap((side) => {
          const participant = side.sportEventParticipant?.participant;
          return participant?.participantType === ParticipantType.TEAM ? [{ sportEventRoundMatchSideId: side.id, teamId: participant.id }] : [];
        }),
      })),
      playerSides: playerSides.map((row) => ({
        sportEventRoundMatchGameId: row.sportEventRoundMatchGameId,
        participantId: row.participantId,
        sportEventRoundMatchSideId: row.sportEventRoundMatchSideId,
      })),
    };
  }

  async findUnfilledWeekSlots(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWeekSlot[]> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      // A week slot is placed by the mapping the events sync reads (#3288).
      select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }), seasons: { select: { id: true, championshipYear: true }, orderBy: { championshipYear: 'desc' } } },
    });
    if (league === null) return [];
    const sportLeagueProviderMappingId = kindMappingIdOf(league.syncProviders);
    if (sportLeagueProviderMappingId === null) return [];
    const seasonIds = ratingWindowSeasonIds(league.seasons, sportLeagueSeasonId);
    if (seasonIds.length === 0) return [];
    const byWeek = { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK };
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId,
        sportLeagueSeasonId: { in: seasonIds },
        isTestData: false,
        status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
        seasonCompetition: { firstGameAt: { not: null } },
        definition: { weekNumber: { not: null }, providerMappings: { some: byWeek } },
      },
      select: {
        id: true,
        sportLeagueSeasonId: true,
        // One game is enough to know the week has some; a relation count would group every game row (WHERE 1=1).
        eventSlot: { select: { sportEventId: true, games: { select: { id: true }, take: 1 } } },
        seasonCompetition: { select: { firstGameAt: true, competition: { select: { sportLeague: { select: { timeZone: true } } } } } },
        definition: { select: { weekNumber: true, providerMappings: { where: byWeek, select: { matchType: true } } } },
      },
      orderBy: { id: 'asc' },
    });
    return slots.flatMap((slot) => {
      const week = calendarWeekOf(slot);
      const event = slot.eventSlot === null ? null : { sportEventId: slot.eventSlot.sportEventId, hasGames: slot.eventSlot.games.length > 0 };
      return week === null ? [] : [{ seasonSlotId: slot.id, sportLeagueSeasonId: slot.sportLeagueSeasonId, week, event }];
    });
  }

  async findGameScores(sportEventRoundMatchGameIds: readonly string[], platformScoringProfileId: string): Promise<RatingGameScores> {
    const scores = await this.prisma.sportEventRoundMatchGamePlayerScore.findMany({
      where: { sportEventRoundMatchGameId: { in: [...sportEventRoundMatchGameIds] }, platformScoringProfileId },
      select: { sportEventRoundMatchGameId: true, participantId: true, value: true },
    });
    const scoreByGameAndPlayer = new Map<string, Map<string, number>>();
    for (const score of scores) {
      const players = scoreByGameAndPlayer.get(score.sportEventRoundMatchGameId) ?? new Map<string, number>();
      players.set(score.participantId, score.value);
      scoreByGameAndPlayer.set(score.sportEventRoundMatchGameId, players);
    }
    return {
      gameIdsScored: new Set(scoreByGameAndPlayer.keys()),
      scoreByGameAndPlayer,
    };
  }

  async writeRatings(input: { writes: readonly RatingWrite[]; ratingAsOfSeasonSlotId: string | null; ratedAt: Date; jobs: readonly BackgroundJobRequest[] }): Promise<void> {
    if (input.writes.length === 0 && input.jobs.length === 0) return;
    // Rows sharing a rating go in one statement: a league's many players who did not play share 0.
    const idsByRating = new Map<number, string[]>();
    for (const write of input.writes) idsByRating.set(write.rating, [...(idsByRating.get(write.rating) ?? []), write.rosterRowId]);
    // The rows locked first in id order (#3302): the roster sync writes the same rows, and
    // statements grouped by rating would otherwise take them in rating order and deadlock with it.
    await this.prisma.$transaction([this.locks.rosterRows(input.writes.map((write) => write.rosterRowId)), ...[...idsByRating].map(([rating, ids]) =>
      // poolmaster-allow-query-in-loop: one statement per distinct rating, in one transaction (waits on #2837)
      this.prisma.sportLeagueSeasonTeamRosterPlayer.updateMany({
        where: { id: { in: ids } },
        data: { rating, ratingAsOfSeasonSlotId: input.ratingAsOfSeasonSlotId, ratedAt: input.ratedAt },
      }))].concat(input.jobs.length === 0 ? [] : [backgroundJobsInsert(this.prisma, input.jobs)]));
  }

  async findFieldRatings(sportEventId: string, participantIds: readonly string[]): Promise<Map<string, number>> {
    if (participantIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { participantId: { in: [...participantIds] }, rating: { not: null }, season: { sportEvents: { some: { id: sportEventId } } } },
      select: { participantId: true, rating: true },
    });
    return new Map(rows.flatMap((row) => (row.rating === null ? [] : [[row.participantId, row.rating] as const])));
  }
}
