/** Prisma adapter for ContestYearReader (#3998): which championship years contests hold, and hold open. */

import type { Prisma } from '@prisma/client';
import type { ChampionshipYearUnfinishedContest, ContestTypeDefinitionReader, ContestYearCounts, ContestYearReader, ContestYearSeason, ContestYearStatus, LeagueChampionshipYearKey } from '@poolmaster/shared/db';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, ContestStatus, type UnfinishedContest } from '@poolmaster/shared/domain';
import type { ContestClient } from '../composition/model-owners';
import { neverOpeningDraft } from './never-opening-draft';

/** Oldest first. */
const CREATED_ORDER = [{ createdAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.ContestFindManyArgs['orderBy'];

/** The league's contests that hold a year, of every championship year but the closed ones named. */
function countedOfOpenYears(leagueId: string, closedYears: readonly number[], now: Date, typeDefinitions: ContestTypeDefinitionReader) {
  return { leagueId, championshipYear: { notIn: [...closedYears] }, NOT: neverOpeningDraft(now, leagueId, typeDefinitions) } satisfies Prisma.ContestWhereInput;
}

export class PrismaContestYearReader implements ContestYearReader {
  constructor(private readonly prisma: ContestClient, private readonly typeDefinitions: ContestTypeDefinitionReader) {}

  async countToGo(leagueId: string, championshipYears: readonly number[]): Promise<ReadonlyMap<number, number>> {
    if (championshipYears.length === 0) return new Map();
    const rows = await this.prisma.contest.groupBy({
      by: ['championshipYear'],
      where: { leagueId, championshipYear: { in: [...championshipYears] }, status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } },
      _count: { _all: true },
      orderBy: { championshipYear: 'asc' },
    });
    return new Map(rows.map((row) => [row.championshipYear, row._count._all]));
  }

  async findOpenYearSeasons(leagueId: string, closedYears: readonly number[], now: Date): Promise<ContestYearSeason[]> {
    const rows = await this.prisma.contest.groupBy({
      by: ['championshipYear', 'sportLeagueSeasonId'],
      where: countedOfOpenYears(leagueId, closedYears, now, this.typeDefinitions),
      orderBy: [{ championshipYear: 'asc' }, { sportLeagueSeasonId: 'asc' }],
    });
    return rows;
  }

  async findUnfinished(leagueId: string, closedYears: readonly number[], now: Date): Promise<UnfinishedContest[]> {
    return this.prisma.contest.findMany({
      where: { ...countedOfOpenYears(leagueId, closedYears, now, this.typeDefinitions), status: { not: ContestStatus.COMPLETED } },
      select: { id: true, name: true, status: true, championshipYear: true },
      orderBy: [...CREATED_ORDER],
    });
  }

  async findOpenYearStatuses(leagueId: string, closedYears: readonly number[], now: Date): Promise<ContestYearStatus[]> {
    const rows = await this.prisma.contest.groupBy({
      by: ['championshipYear', 'status'],
      where: countedOfOpenYears(leagueId, closedYears, now, this.typeDefinitions),
      orderBy: [{ championshipYear: 'asc' }, { status: 'asc' }],
    });
    return rows;
  }

  async countOfYear({ leagueId, championshipYear }: LeagueChampionshipYearKey, now: Date): Promise<ContestYearCounts> {
    const rows = await this.prisma.contest.groupBy({
      by: ['status'],
      where: { leagueId, championshipYear, NOT: neverOpeningDraft(now, leagueId, this.typeDefinitions) },
      _count: { _all: true },
    });
    const countOf = (counted: typeof rows) => counted.reduce((sum, row) => sum + row._count._all, 0);
    return { contestCount: countOf(rows), unfinishedContestCount: countOf(rows.filter((row) => row.status !== ContestStatus.COMPLETED)) };
  }

  async findUnfinishedOfYears(championshipYears: readonly number[], now: Date): Promise<ChampionshipYearUnfinishedContest[]> {
    if (championshipYears.length === 0) return [];
    const unfinished = { championshipYear: { in: [...championshipYears] }, status: { not: ContestStatus.COMPLETED } };
    // The leagues first: the never-opening rule is read per league (`neverOpeningDraft`), so the
    // second read leaves out each league's drafts that can never open in one statement.
    const leagues = await this.prisma.contest.groupBy({ by: ['leagueId'], where: unfinished, orderBy: { leagueId: 'asc' } });
    if (leagues.length === 0) return [];
    return this.prisma.contest.findMany({
      where: { ...unfinished, NOT: { OR: leagues.map(({ leagueId }) => ({ leagueId, ...neverOpeningDraft(now, leagueId, this.typeDefinitions) })) } },
      select: { id: true, name: true, status: true, championshipYear: true, leagueId: true, sportLeagueSeasonId: true },
      orderBy: [...CREATED_ORDER],
    });
  }

  async findLeaguesToClose(championshipYear: number): Promise<string[]> {
    // Asked once no counted contest of the year is unfinished: every league with one then has a
    // final contest, and a league with only drafts that never opened has none.
    const rows = await this.prisma.contest.groupBy({
      by: ['leagueId'],
      where: { championshipYear, status: ContestStatus.COMPLETED, league: { closedYears: { none: { championshipYear } } } },
      orderBy: { leagueId: 'asc' },
    });
    return rows.map((row) => row.leagueId);
  }
}
