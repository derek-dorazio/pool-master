/**
 * Prisma adapter for the ContestFinishRepository port (#863): each squad's finish in a settled contest.
 */

import type { ContestFinishRepository } from '@poolmaster/shared/db';
import type { ContestSquadFinish } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

const FINISH_SELECT = {
  leagueId: true,
  championshipYear: true,
  squadId: true,
  contestId: true,
  place: true,
  tiedCount: true,
  rankedEntryCount: true,
} as const;

export class PrismaContestFinishRepository implements ContestFinishRepository {
  constructor(private readonly prisma: ClientFor<'championship'>) {}

  async replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.contestSquadFinish.deleteMany({ where: { contestId } });
      if (finishes.length === 0) return 0;
      const result = await tx.contestSquadFinish.createMany({ data: [...finishes] });
      return result.count;
    });
  }

  async findOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<ContestSquadFinish[]> {
    return this.prisma.contestSquadFinish.findMany({ where: { leagueId, championshipYear: { notIn: [...closedYears] } }, select: FINISH_SELECT });
  }

  async findByLeagueYear(leagueId: string, championshipYear: number): Promise<ContestSquadFinish[]> {
    return this.prisma.contestSquadFinish.findMany({ where: { leagueId, championshipYear }, select: FINISH_SELECT });
  }

  async findWinnersAndSquadFinishes(contestIds: readonly string[], squadId: string | null): Promise<ContestSquadFinish[]> {
    if (contestIds.length === 0) return [];
    return this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: [...contestIds] }, OR: [{ place: 1 }, ...(squadId === null ? [] : [{ squadId }])] },
      orderBy: { squadId: 'asc' },
      select: FINISH_SELECT,
    });
  }

  async findOfContests(contestIds: readonly string[]): Promise<ContestSquadFinish[]> {
    if (contestIds.length === 0) return [];
    return this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: [...contestIds] } },
      orderBy: [{ place: 'asc' }, { squadId: 'asc' }],
      select: FINISH_SELECT,
    });
  }

  async findRankedEntryCounts(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (contestIds.length === 0) return new Map();
    // Every finish of a contest carries how many entries it ranked, and one anybody placed in has a 1st place.
    const rows = await this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: [...contestIds] }, place: 1 },
      distinct: ['contestId'],
      select: { contestId: true, rankedEntryCount: true },
    });
    return new Map(rows.map((row) => [row.contestId, row.rankedEntryCount]));
  }
}
