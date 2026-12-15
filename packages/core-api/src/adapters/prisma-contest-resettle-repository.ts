/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * three statements however many there are, and each contest's re-settle recorded on it with its
 * follow-up jobs.
 */

import type { ContestResettleRepository, ResettleCandidate, ResettleCandidateFilter } from '@poolmaster/shared/db';
import { ContestStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { updateContest } from './prisma-contest-repository';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaContestResettleRepository implements ContestResettleRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findCandidates(seasonSlotId: string, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]> {
    // The slot's Season first, so the contests' slot rows are found by their (Season, slot) index.
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
    if (slot === null) return [];
    const rows = await this.prisma.contestSeasonSlot.findMany({
      where: {
        sportLeagueSeasonId: slot.sportLeagueSeasonId,
        sportLeagueSeasonCompetitionSlotId: seasonSlotId,
        contest: only === undefined ? { status: { not: ContestStatus.DRAFT } } : { contestType: only.contestType, status: only.status },
      },
      select: { contest: { select: { id: true, name: true, contestType: true, championshipYear: true, resettledAt: true, league: { select: { id: true, name: true } } } } },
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
      resettledAt: contest.resettledAt,
    }));
  }

  async findResettledAt(contestId: string): Promise<Date | null> {
    const row = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { resettledAt: true } });
    return row?.resettledAt ?? null;
  }

  async markResettled(contestId: string, resettledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await updateContest(tx, contestId, { resettledAt });
      await insertBackgroundJobs(tx, jobs);
    });
  }
}
