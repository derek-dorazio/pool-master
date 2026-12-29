/**
 * Prisma adapter for the LeagueChampionshipYearRepository port (#2021): the close of a league's
 * championship years, and whether one is closed.
 */

import type { BackgroundJobRepository, LeagueChampionshipYearKey, LeagueChampionshipYearRecord, LeagueChampionshipYearRepository } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

export class PrismaLeagueChampionshipYearRepository implements LeagueChampionshipYearRepository {
  constructor(
    private readonly prisma: ClientFor<'championship'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
  ) {}

  async isClosed({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<boolean> {
    const row = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { id: true },
    });
    return row !== null;
  }

  async close({ leagueId, championshipYear }: LeagueChampionshipYearKey, closedAt: Date, record: LeagueChampionshipYearRecord, jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    // The unique key lets one close through; a year closed already
    // keeps its first close and its record (#2666, #3971), written only with the close that made
    // the row. Each table is one multi-row insert, however many contests and squads.
    return this.prisma.$transaction(async (tx): Promise<boolean> => {
      const { platformPointsProfileId, platformChampionshipProfileId, cupName } = record;
      const { count } = await tx.leagueChampionshipYear.createMany({
        data: [{ leagueId, championshipYear, closedAt, platformPointsProfileId, platformChampionshipProfileId, cupName }],
        skipDuplicates: true,
      });
      if (count !== 1) return false;
      const closed = await tx.leagueChampionshipYear.findUniqueOrThrow({ where: { leagueId_championshipYear: { leagueId, championshipYear } }, select: { id: true } });
      if (record.standings.length > 0) {
        await tx.leagueChampionshipYearStanding.createMany({ data: record.standings.map((row) => ({ leagueChampionshipYearId: closed.id, ...row })) });
      }
      if (record.contests.length > 0) {
        const written = await tx.leagueChampionshipYearContest.createManyAndReturn({
          data: record.contests.map(({ finishes: _finishes, trophySlotDefinitionIds: _slots, ...contest }) => ({ leagueChampionshipYearId: closed.id, ...contest })),
          select: { id: true, contestId: true },
        });
        const rowIdOf = new Map(written.map((row) => [row.contestId, row.id]));
        const rowIdFor = (contestId: string): string => {
          const id = rowIdOf.get(contestId);
          if (id === undefined) throw new Error(`The closed year's row for contest ${contestId} was not written.`);
          return id;
        };
        const trophySlots = record.contests.flatMap((contest) => contest.trophySlotDefinitionIds.map((sportLeagueCompetitionSlotId) => ({
          leagueChampionshipYearContestId: rowIdFor(contest.contestId),
          sportLeagueCompetitionSlotId,
        })));
        if (trophySlots.length > 0) await tx.leagueChampionshipYearContestTrophySlot.createMany({ data: trophySlots });
        const finishes = record.contests.flatMap((contest) => contest.finishes.map((finish) => ({
          leagueChampionshipYearContestId: rowIdFor(contest.contestId),
          ...finish,
        })));
        if (finishes.length > 0) await tx.leagueChampionshipYearContestFinish.createMany({ data: finishes });
      }
      // The close's follow-ups (its year in review) land with it, and only with the close that made the row.
      await this.jobQueue.enqueueAll(jobs);
      return true;
    });
  }

  async countSavedHistoryOfSquad(squadId: string): Promise<number> {
    const [standings, finishes] = await Promise.all([
      this.prisma.leagueChampionshipYearStanding.count({ where: { squadId } }),
      this.prisma.leagueChampionshipYearContestFinish.count({ where: { squadId } }),
    ]);
    return standings + finishes;
  }

  async deleteAllOfLeague(leagueId: string): Promise<void> {
    await this.prisma.leagueChampionshipYear.deleteMany({ where: { leagueId } });
  }
}
