/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * three statements however many there are, its record written with its job, and each contest's
 * re-settle marked done with its follow-up jobs.
 */

import type { PrismaClient } from '@prisma/client';
import type { ResettleCandidate, ResettleContestRow, SeasonSlotResettleRepository } from '@poolmaster/shared/db';
import { ContestStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';

const CONTEST_ROW_SELECT = {
  id: true,
  seasonSlotResettleId: true,
  contestId: true,
  settledAt: true,
  resettle: { select: { seasonSlotId: true, resettledAt: true } },
} as const;

function toContestRow(row: { id: string; seasonSlotResettleId: string; contestId: string; settledAt: Date | null; resettle: { seasonSlotId: string; resettledAt: Date } }): ResettleContestRow {
  return {
    id: row.id,
    seasonSlotResettleId: row.seasonSlotResettleId,
    contestId: row.contestId,
    seasonSlotId: row.resettle.seasonSlotId,
    resettledAt: row.resettle.resettledAt,
    settledAt: row.settledAt,
  };
}

export class PrismaSeasonSlotResettleRepository implements SeasonSlotResettleRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findCandidates(seasonSlotId: string): Promise<ResettleCandidate[]> {
    // The slot's Season first, so the contests' slot rows are found by their (Season, slot) index.
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
    if (slot === null) return [];
    const rows = await this.prisma.contestSeasonSlot.findMany({
      where: { sportLeagueSeasonId: slot.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, contest: { status: { not: ContestStatus.DRAFT } } },
      select: { contest: { select: { id: true, name: true, contestType: true, championshipYear: true, league: { select: { id: true, name: true } } } } },
      orderBy: { contestId: 'asc' },
    });
    const contests = rows.map((row) => row.contest);
    // A league's closed years, for every league and year among them, in one read.
    const closed = contests.length === 0 ? [] : await this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId: { in: [...new Set(contests.map((contest) => contest.league.id))] }, championshipYear: { in: [...new Set(contests.map((contest) => contest.championshipYear))] } },
      select: { leagueId: true, championshipYear: true },
    });
    const isClosed = (leagueId: string, year: number) => closed.some((row) => row.leagueId === leagueId && row.championshipYear === year);
    return contests.map((contest) => ({
      contestId: contest.id,
      contestName: contest.name,
      contestType: contest.contestType,
      leagueId: contest.league.id,
      leagueName: contest.league.name,
      championshipYear: contest.championshipYear,
      yearClosed: isClosed(contest.league.id, contest.championshipYear),
    }));
  }

  async create(
    input: { id: string; seasonSlotId: string; resettledByUserId: string; resettledAt: Date; contestIds: readonly string[] },
    jobs: readonly BackgroundJobRequest[],
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.seasonSlotResettle.create({
        data: { id: input.id, seasonSlotId: input.seasonSlotId, resettledByUserId: input.resettledByUserId, resettledAt: input.resettledAt },
        select: { id: true },
      });
      await tx.seasonSlotResettleContest.createMany({ data: input.contestIds.map((contestId) => ({ seasonSlotResettleId: input.id, contestId })) });
      await insertBackgroundJobs(tx, jobs);
    });
  }

  async findContests(seasonSlotResettleId: string): Promise<ResettleContestRow[]> {
    const rows = await this.prisma.seasonSlotResettleContest.findMany({ where: { seasonSlotResettleId }, select: CONTEST_ROW_SELECT, orderBy: { contestId: 'asc' } });
    return rows.map(toContestRow);
  }

  async findContest(seasonSlotResettleContestId: string): Promise<ResettleContestRow | null> {
    const row = await this.prisma.seasonSlotResettleContest.findUnique({ where: { id: seasonSlotResettleContestId }, select: CONTEST_ROW_SELECT });
    return row === null ? null : toContestRow(row);
  }

  async markSettled(seasonSlotResettleContestId: string, settledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<{ marked: boolean; remaining: number }> {
    return this.prisma.$transaction(async (tx) => {
      const { seasonSlotResettleId } = await tx.seasonSlotResettleContest.findUniqueOrThrow({ where: { id: seasonSlotResettleContestId }, select: { seasonSlotResettleId: true } });
      const moved = await tx.seasonSlotResettleContest.updateMany({ where: { id: seasonSlotResettleContestId, settledAt: null }, data: { settledAt } });
      if (moved.count > 0) await insertBackgroundJobs(tx, jobs);
      const remaining = await tx.seasonSlotResettleContest.count({ where: { seasonSlotResettleId, settledAt: null } });
      return { marked: moved.count > 0, remaining };
    });
  }
}
