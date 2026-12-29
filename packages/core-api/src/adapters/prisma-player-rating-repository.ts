/**
 * Prisma adapter for the ratings stored on the roster rows (#2028): read for the job that rates
 * them, written by it, and read by participant to order a field. A row's team and position are the
 * sport catalog's, named here by id.
 */

import type { PlayerRatingRepository, RatingWrite, StoredRosterRating } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { ParticipantWriterDeps } from './prisma-sport-league-participant-repository';

export class PrismaPlayerRatingRepository implements PlayerRatingRepository {
  constructor(private readonly prisma: ClientFor<'participants'>, private readonly deps: Pick<ParticipantWriterDeps, 'jobQueue'> & { readonly locks: Pick<ParticipantWriterDeps['locks'], 'rosterRows'> }) {}

  async findStoredRatings(sportLeagueSeasonId: string, positionIds: readonly string[]): Promise<StoredRosterRating[]> {
    if (positionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { sportLeagueSeasonId, sportLeaguePositionId: { in: [...positionIds] } },
      select: { id: true, participantId: true, seasonTeamId: true, sportLeaguePositionId: true, rating: true, ratingAsOfSeasonSlotId: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ id, sportLeaguePositionId, ...row }) => ({ rosterRowId: id, positionId: sportLeaguePositionId, ...row }));
  }

  async writeRatings(input: { writes: readonly RatingWrite[]; ratingAsOfSeasonSlotId: string | null; ratedAt: Date; jobs: readonly BackgroundJobRequest[] }): Promise<void> {
    if (input.writes.length === 0 && input.jobs.length === 0) return;
    // Rows sharing a rating go in one statement: a league's many players who did not play share 0.
    const idsByRating = new Map<number, string[]>();
    for (const write of input.writes) idsByRating.set(write.rating, [...(idsByRating.get(write.rating) ?? []), write.rosterRowId]);
    // The rows locked first in id order (#3302): the roster sync writes the same rows, and
    // statements grouped by rating would otherwise take them in rating order and deadlock with it.
    if (input.writes.length > 0) {
      await this.prisma.$transaction([this.deps.locks.rosterRows(input.writes.map((write) => write.rosterRowId)), ...[...idsByRating].map(([rating, ids]) =>
        // poolmaster-allow-query-in-loop: one statement per distinct rating, in one transaction (waits on #2837)
        this.prisma.sportLeagueSeasonTeamRosterPlayer.updateMany({
          where: { id: { in: ids } },
          data: { rating, ratingAsOfSeasonSlotId: input.ratingAsOfSeasonSlotId, ratedAt: input.ratedAt },
        }))]);
    }
    await this.deps.jobQueue.enqueueAll(input.jobs);
  }

  async findRatingsOfParticipants(sportLeagueSeasonId: string, participantIds: readonly string[]): Promise<Map<string, number>> {
    if (participantIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { sportLeagueSeasonId, participantId: { in: [...participantIds] }, rating: { not: null } },
      select: { participantId: true, rating: true },
    });
    return new Map(rows.flatMap((row) => (row.rating === null ? [] : [[row.participantId, row.rating] as const])));
  }
}
