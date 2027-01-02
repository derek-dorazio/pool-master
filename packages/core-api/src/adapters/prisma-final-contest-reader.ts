/** Prisma adapter for FinalContestReader (#3998): a league's completed contests of its open championship years. */

import type { Prisma } from '@prisma/client';
import type { ContestTypeDefinitionReader, FinalContest, FinalContestReader, FinalContestSetup, FinalContestSetupWithEntries, FinalContestWithEntryCount, LeagueChampionshipYearKey } from '@poolmaster/shared/db';
import { ContestStatus, rankingContestTypes } from '@poolmaster/shared/domain';
import type { ContestClient } from '../composition/model-owners';
import { TEMPLATE_COVERAGE_MODE_SELECT } from './prisma-contest-repository';

const FINAL_CONTEST_SELECT = {
  id: true,
  name: true,
  contestType: true,
  sportLeagueSeasonId: true,
  endsAt: true,
  settledAt: true,
  championshipYear: true,
} as const satisfies Prisma.ContestSelect;

/** What a final contest's trophy is keyed and named from, of the contests owner's own tables. */
const CONTEST_SETUP_SELECT = {
  id: true,
  name: true,
  contestType: true,
  sportLeagueSeasonId: true,
  endsAt: true,
  settledAt: true,
  configuration: { select: { template: { select: { id: true, name: true, ...TEMPLATE_COVERAGE_MODE_SELECT } } } },
  seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } },
} as const satisfies Prisma.ContestSelect;

/** In the order they settled, two that settled together by id. */
const SETTLED_ORDER = [{ settledAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.ContestFindManyArgs['orderBy'];

export class PrismaFinalContestReader implements FinalContestReader {
  constructor(private readonly prisma: ContestClient, private readonly typeDefinitions: ContestTypeDefinitionReader) {}

  async findOfYear(leagueId: string, championshipYear: number): Promise<FinalContest[]> {
    return this.findCompleted({ leagueId, championshipYear });
  }

  async findWithEntryCountsOfYear(leagueId: string, championshipYear: number): Promise<FinalContestWithEntryCount[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, championshipYear, status: ContestStatus.COMPLETED },
      select: { ...FINAL_CONTEST_SELECT, _count: { select: { entries: true } } },
    });
    return rows.map(({ _count, ...row }) => {
      const contest = finalContestOf(row, this.typeDefinitions);
      if (contest.completedAt === null) throw new Error(`Contest ${row.id} is completed but has no end or settled time.`);
      return { ...contest, completedAt: contest.completedAt, entryCount: _count.entries };
    });
  }

  async findPlacedIn(leagueId: string, championshipYear: number, squadId: string, place: number | null): Promise<FinalContest[]> {
    return this.findCompleted({ leagueId, championshipYear, squadFinishes: { some: { squadId, ...(place !== null && { place }) } } });
  }

  async findEntered(leagueId: string, championshipYear: number, squadId: string): Promise<FinalContest[]> {
    return this.findCompleted({ leagueId, championshipYear, entries: { some: { squadId } } });
  }

  async findLatestEntered(leagueId: string, championshipYear: number, squadId: string, limit: number): Promise<FinalContest[]> {
    return this.findCompleted({ leagueId, championshipYear, entries: { some: { squadId } } }, {
      // A contest completed before its settled time was kept comes last.
      orderBy: [{ settledAt: { sort: 'desc', nulls: 'last' } }, { name: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  async findFinalSince(leagueId: string, since: Date, closedYears: readonly number[]): Promise<FinalContest[]> {
    return this.findCompleted({ leagueId, championshipYear: { notIn: [...closedYears] }, ...wentFinalSince(since) });
  }

  async findFinalYears(leagueId: string, closedYears: readonly number[]): Promise<number[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.COMPLETED, championshipYear: { notIn: [...closedYears] } },
      select: { championshipYear: true },
      distinct: ['championshipYear'],
      orderBy: { championshipYear: 'desc' },
    });
    return rows.map((row) => row.championshipYear);
  }

  async countEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const rows = await this.prisma.contestEntry.groupBy({
      by: ['contestId'],
      where: { contestId: { in: [...contestIds] } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.contestId, row._count._all]));
  }

  async findSettledTimes(contestIds: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contest.findMany({
      where: { id: { in: [...new Set(contestIds)] } },
      select: { id: true, settledAt: true },
    });
    return new Map(rows.map(({ id, settledAt }) => {
      if (settledAt === null) throw new Error(`Contest ${id} has squad finishes but no settled time.`);
      return [id, settledAt] as const;
    }));
  }

  async findSetupsOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<FinalContestSetup[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.COMPLETED, contestType: { in: rankingContestTypes(this.typeDefinitions.allDefinitions()) }, championshipYear: { notIn: [...closedYears] } },
      orderBy: [...SETTLED_ORDER],
      select: CONTEST_SETUP_SELECT,
    });
    return rows.map((row) => contestSetupOf(row, this.typeDefinitions));
  }

  async findSetupsWithEntriesOfYear({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<FinalContestSetupWithEntries[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, championshipYear, status: ContestStatus.COMPLETED },
      orderBy: [...SETTLED_ORDER],
      select: { ...CONTEST_SETUP_SELECT, entries: { select: { squadId: true } } },
    });
    return rows.map(({ entries, ...row }) => ({
      ...contestSetupOf(row, this.typeDefinitions),
      entryCount: entries.length,
      enteredSquadIds: [...new Set(entries.map((entry) => entry.squadId))],
    }));
  }

  /** The completed contests a fixed where picks; `newest` orders them and stops at the first few. */
  private async findCompleted(where: Prisma.ContestWhereInput, newest: Pick<Prisma.ContestFindManyArgs, 'orderBy' | 'take'> = {}): Promise<FinalContest[]> {
    const rows = await this.prisma.contest.findMany({ ...newest, where: { ...where, status: ContestStatus.COMPLETED }, select: FINAL_CONTEST_SELECT });
    return rows.map((row) => finalContestOf(row, this.typeDefinitions));
  }
}

function finalContestOf({ endsAt, settledAt, ...row }: Prisma.ContestGetPayload<{ select: typeof FINAL_CONTEST_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): FinalContest {
  return { ...row, typeDefinition: typeDefinitions.definitionOf(row.contestType), completedAt: endsAt ?? settledAt };
}

function contestSetupOf(row: Prisma.ContestGetPayload<{ select: typeof CONTEST_SETUP_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): FinalContestSetup {
  // A contest is completed by settlement, which sets the time: one without it is a broken row.
  if (row.settledAt === null) throw new Error(`Contest ${row.id} is completed but has no settled time.`);
  return {
    id: row.id,
    name: row.name,
    contestType: row.contestType,
    typeDefinition: typeDefinitions.definitionOf(row.contestType),
    sportLeagueSeasonId: row.sportLeagueSeasonId,
    endedAt: row.endsAt,
    settledAt: row.settledAt,
    template: row.configuration?.template ?? null,
    seasonSlotIds: row.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId),
  };
}

/**
 * Went final at or after the moment: its end, or for a contest with no end the time it settled,
 * as a list dates it (`FinalContest.completedAt`).
 */
function wentFinalSince(since: Date): Prisma.ContestWhereInput {
  return { OR: [{ endsAt: { gte: since } }, { endsAt: null, settledAt: { gte: since } }] };
}
