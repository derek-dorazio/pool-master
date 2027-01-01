/**
 * Prisma adapter for a root admin's Re-settle of a Season slot (18.B): the contests it reaches in
 * a fixed number of statements however many there are, counted the same way for its consequence
 * (#3300), and each contest's re-settle recorded on it with its follow-up jobs.
 */

import type { Prisma } from '@prisma/client';
import type { BackgroundJobRepository, ContestResettleRepository, ResettleCandidate, ResettleCandidateFilter, SeasonSlotOfSeason } from '@poolmaster/shared/db';
import { ContestStatus, type BackgroundJobRequest, type SlotResettleConsequence } from '@poolmaster/shared/domain';
import { updateContest } from './prisma-contest-repository';
import type { ContestClient } from '../composition/model-owners';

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

/** The narrowed case: only the contests of the named types in the named status. */
function typesInStatusWhere(only: ResettleCandidateFilter): Prisma.ContestWhereInput {
  return { contestType: { in: [...only.contestTypes] }, status: only.status };
}

export class PrismaContestResettleRepository implements ContestResettleRepository {
  constructor(private readonly prisma: ContestClient, private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>) {}

  async findCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]> {
    const contests = await this.prisma.contest.findMany({
      where: resettleCandidatesWhere(slot, only === undefined ? EVERY_STARTED_CONTEST : typesInStatusWhere(only)),
      select: { id: true, name: true, leagueId: true, resettledAt: true },
      orderBy: { id: 'asc' },
    });
    return contests.map(({ id, name, leagueId, resettledAt }) => ({ contestId: id, contestName: name, leagueId, resettledAt }));
  }

  async countCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<SlotResettleConsequence['resettles']> {
    // One row per league holding one of them, with how many it holds.
    const byLeague = await this.prisma.contest.groupBy({
      by: ['leagueId'],
      where: resettleCandidatesWhere(slot, only === undefined ? EVERY_STARTED_CONTEST : typesInStatusWhere(only)),
      _count: { _all: true },
    });
    return { contests: byLeague.reduce((sum, league) => sum + league._count._all, 0), leagues: byLeague.length };
  }

  async findResettledAt(contestId: string): Promise<Date | null> {
    const row = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { resettledAt: true } });
    return row?.resettledAt ?? null;
  }

  async markResettled(contestId: string, resettledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await updateContest(tx, contestId, { resettledAt });
      await this.jobQueue.enqueueAll(jobs);
    });
  }
}
