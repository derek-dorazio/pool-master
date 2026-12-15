/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * a fixed number of statements however many there are, counted the same way for its consequence
 * (#3300), and each contest's re-settle recorded on it with its follow-up jobs.
 */

import type { Prisma } from '@prisma/client';
import type { ContestResettleRepository, ResettleCandidate, ResettleCandidateFilter, SeasonSlotOfSeason } from '@poolmaster/shared/db';
import { ContestStatus, type BackgroundJobRequest, type SlotResettleConsequence } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { contestReachOf, updateContest } from './prisma-contest-repository';
import type { RepositoryClient } from '../core/repository-client';

/**
 * The contests a Re-settle of the slot reaches: those covering it that match `contests`, which each
 * method forks on its own filter (every one past DRAFT, or one type in one status). The one filter the Re-settle's job lists them by and a root admin's
 * consequence counts them by (#3300).
 */
function resettleCandidatesWhere(slot: SeasonSlotOfSeason, contests: Prisma.ContestWhereInput): Prisma.ContestWhereInput {
  return {
    ...contests,
    seasonSlots: { some: { sportLeagueSeasonId: slot.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: slot.seasonSlotId } },
  };
}

/** The every-started case: every contest past DRAFT, which never settled. */
const EVERY_STARTED_CONTEST: Prisma.ContestWhereInput = { status: { not: ContestStatus.DRAFT } };

/** The one-type-status case: only the contests of the named type in the named status. */
function oneTypeStatusWhere(only: ResettleCandidateFilter): Prisma.ContestWhereInput {
  return { contestType: only.contestType, status: only.status };
}

/**
 * A league's close of the championship year of the slot's Season (#2021): every contest covering
 * the slot counts toward that year (its year is its Season's, by the contest's Season foreign key),
 * so a league that closed it has its contests' results stand. Shared by the job's list and the count.
 */
function closedYearOfSeasonWhere(sportLeagueSeasonId: string): Prisma.LeagueChampionshipYearWhereInput {
  return { year: { seasons: { some: { id: sportLeagueSeasonId } } } };
}

export class PrismaContestResettleRepository implements ContestResettleRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findCandidates(seasonSlotId: string, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]> {
    // The slot's Season first, so the contests' slot rows are found by their (Season, slot) index.
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
    if (slot === null) return [];
    const contests = await this.prisma.contest.findMany({
      where: resettleCandidatesWhere(
        { seasonSlotId, sportLeagueSeasonId: slot.sportLeagueSeasonId },
        only === undefined ? EVERY_STARTED_CONTEST : oneTypeStatusWhere(only),
      ),
      select: { id: true, name: true, contestType: true, championshipYear: true, resettledAt: true, league: { select: { id: true, name: true } } },
      orderBy: { id: 'asc' },
    });
    // The leagues among them that closed the Season's year, in one read.
    const closed = contests.length === 0 ? [] : await this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId: { in: [...new Set(contests.map((contest) => contest.league.id))] }, ...closedYearOfSeasonWhere(slot.sportLeagueSeasonId) },
      select: { leagueId: true },
    });
    const closedLeagueIds = new Set(closed.map((row) => row.leagueId));
    return contests.map((contest) => ({
      contestId: contest.id,
      contestName: contest.name,
      contestType: contest.contestType,
      leagueId: contest.league.id,
      leagueName: contest.league.name,
      championshipYear: contest.championshipYear,
      yearClosed: closedLeagueIds.has(contest.league.id),
      resettledAt: contest.resettledAt,
    }));
  }

  async countCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<Pick<SlotResettleConsequence, 'resettles' | 'standsYearClosed'>> {
    const candidates = resettleCandidatesWhere(slot, only === undefined ? EVERY_STARTED_CONTEST : oneTypeStatusWhere(only));
    const yearClosed: Prisma.ContestWhereInput = { league: { closedYears: { some: closedYearOfSeasonWhere(slot.sportLeagueSeasonId) } } };
    const [resettles, standsYearClosed] = await Promise.all([
      contestReachOf(this.prisma, { AND: [candidates, { NOT: yearClosed }] }),
      contestReachOf(this.prisma, { AND: [candidates, yearClosed] }),
    ]);
    return { resettles, standsYearClosed };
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
