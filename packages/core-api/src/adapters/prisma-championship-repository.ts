/**
 * Prisma adapter for the ChampionshipRepository port (#863).
 */

import type { Prisma } from '@prisma/client';
import type { ChampionshipRepository, FinalContest, FinishedContest, HistoryContest, HistoryContestTrophy, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import { contestCountsInCup, ContestStatus, ContestType, soleItem, trophyKeyOf, type ContestSquadFinish, type SettledContestSquadFinish, ACTIVE_LEAGUE_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { previousSeasonsOf, TROPHY_CONTEST_PARTS_SELECT, trophyContestPartsOf, type TrophyContestParts } from './trophy-contest-parts';
import type { RepositoryClient } from '../core/repository-client';

const FINISH_SELECT = {
  leagueId: true,
  championshipYear: true,
  squadId: true,
  contestId: true,
  place: true,
  tiedCount: true,
  rankedEntryCount: true,
  // The contest's settled time is the finish's (#2022): it is not copied onto the row.
  contest: { select: { settledAt: true } },
} as const;

/** Finishes in the order their contests settled, then by contest. */
const SETTLED_ORDER = [{ contest: { settledAt: 'asc' } }, { contestId: 'asc' }] as const;

/** A finish row as read; its contest settled when it was written, so a contest with no settled time is a broken row. */
function settledFinishOf({ contest, ...finish }: ContestSquadFinish & { contest: { settledAt: Date | null } }): SettledContestSquadFinish {
  if (contest.settledAt === null) throw new Error(`Contest ${finish.contestId} has squad finishes but no settled time.`);
  return { ...finish, settledAt: contest.settledAt };
}

export class PrismaChampionshipRepository implements ChampionshipRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.contestSquadFinish.deleteMany({ where: { contestId } });
      if (finishes.length === 0) return 0;
      const result = await tx.contestSquadFinish.createMany({ data: [...finishes] });
      return result.count;
    });
  }

  async findCupContestIds(leagueId: string, championshipYears: readonly number[]): Promise<Set<string>> {
    if (championshipYears.length === 0) return new Set();
    // A contest is a cup contest when one of the league's cups on its Season counts it (#2036):
    // `contestCountsInCup` over the cup's definition, the one counting rule.
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, championshipYear: { in: [...championshipYears] }, sportLeagueSeason: { cups: { some: { leagueId } } } },
      select: {
        id: true,
        contestType: true,
        configuration: { select: { template: { select: { countsInCups: true } } } },
        seasonSlots: { select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } },
        sportLeagueSeason: {
          select: {
            cups: {
              where: { leagueId },
              select: {
                cupDefinition: {
                  select: {
                    coverage: true,
                    slots: { select: { sportLeagueCompetitionSlotId: true } },
                    contestTypes: { select: { contestType: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    return new Set(rows.filter((row) => {
      const contest = {
        contestType: row.contestType,
        countsInCups: row.configuration?.template.countsInCups ?? false,
        slotDefinitionIds: row.seasonSlots.map((covered) => covered.seasonSlot.sportLeagueCompetitionSlotId),
      };
      return row.sportLeagueSeason.cups.some(({ cupDefinition }) => contestCountsInCup(contest, {
        coverage: cupDefinition.coverage,
        slotDefinitionIds: cupDefinition.slots.map((slot) => slot.sportLeagueCompetitionSlotId),
        contestTypes: cupDefinition.contestTypes.map((type) => type.contestType),
      }));
    }).map((row) => row.id));
  }

  async findOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<SettledContestSquadFinish[]> {
    const rows = await this.prisma.contestSquadFinish.findMany({
      where: { leagueId, championshipYear: { notIn: [...closedYears] } },
      orderBy: [...SETTLED_ORDER],
      select: FINISH_SELECT,
    });
    return rows.map(settledFinishOf);
  }

  async findByLeagueYear(leagueId: string, championshipYear: number): Promise<SettledContestSquadFinish[]> {
    const rows = await this.prisma.contestSquadFinish.findMany({ where: { leagueId, championshipYear }, orderBy: [...SETTLED_ORDER], select: FINISH_SELECT });
    return rows.map(settledFinishOf);
  }

  async findWinnersAndSquadFinishes(contestIds: readonly string[], squadId: string | null): Promise<SettledContestSquadFinish[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: [...contestIds] }, OR: [{ place: 1 }, ...(squadId === null ? [] : [{ squadId }])] },
      select: FINISH_SELECT,
    });
    return rows.map(settledFinishOf);
  }

  async countUnfinishedContestsByYear(leagueId: string): Promise<ReadonlyMap<number, number>> {
    const rows = await this.prisma.contest.groupBy({
      by: ['championshipYear'],
      where: {
        leagueId,
        status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] },
      },
      _count: { _all: true },
      orderBy: { championshipYear: 'asc' },
    });
    return new Map(rows.map((row) => [row.championshipYear, row._count._all]));
  }

  async findFinalContestsOfYear(leagueId: string, championshipYear: number): Promise<FinalContest[]> {
    return this.findCompletedContests({ leagueId, championshipYear });
  }

  async findFinishedContestsOfYear(leagueId: string, championshipYear: number): Promise<FinishedContest[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, championshipYear, status: ContestStatus.COMPLETED },
      select: {
        id: true,
        name: true,
        contestType: true,
        endsAt: true,
        settledAt: true,
        sportLeagueSeason: { select: { sportLeague: { select: { name: true } } } },
        _count: { select: { entries: true } },
        // Every finish of a contest carries how many entries it ranked, and one anybody placed in has a 1st place.
        squadFinishes: { where: { place: 1 }, select: { rankedEntryCount: true } },
      },
    });
    return rows.map((row) => {
      const completedAt = row.endsAt ?? row.settledAt;
      if (completedAt === null) throw new Error(`Contest ${row.id} is completed but has no end or settled time.`);
      return {
        id: row.id,
        contestId: row.id,
        name: row.name,
        contestType: row.contestType,
        sportLeagueName: row.sportLeagueSeason.sportLeague.name,
        completedAt,
        entryCount: row._count.entries,
        rankedEntryCount: row.squadFinishes.at(0)?.rankedEntryCount ?? 0,
      };
    });
  }

  async findFinalContestsPlacedIn(leagueId: string, championshipYear: number, squadId: string, place: number | null): Promise<FinalContest[]> {
    return this.findCompletedContests({ leagueId, championshipYear, squadFinishes: { some: { squadId, ...(place !== null && { place }) } } });
  }

  async findFinalContestsEntered(leagueId: string, championshipYear: number, squadId: string): Promise<FinalContest[]> {
    return this.findCompletedContests({ leagueId, championshipYear, entries: { some: { squadId } } });
  }

  async findLatestFinalContestsEntered(leagueId: string, championshipYear: number, squadId: string, limit: number): Promise<FinalContest[]> {
    return this.findCompletedContests({ leagueId, championshipYear, entries: { some: { squadId } } }, {
      // A contest completed before its settled time was kept comes last.
      orderBy: [{ settledAt: { sort: 'desc', nulls: 'last' } }, { name: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  async findFinalContestsSince(leagueId: string, since: Date, closedYears: readonly number[]): Promise<FinalContest[]> {
    return this.findCompletedContests({ leagueId, championshipYear: { notIn: [...closedYears] }, ...wentFinalSince(since) });
  }

  async findOpenFinalYears(leagueId: string, closedYears: readonly number[]): Promise<number[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.COMPLETED, championshipYear: { notIn: [...closedYears] } },
      select: { championshipYear: true },
      distinct: ['championshipYear'],
      orderBy: { championshipYear: 'desc' },
    });
    return rows.map((row) => row.championshipYear);
  }

  /** The completed contests a fixed where picks, each with its sports league's name; `newest` orders them and stops at the first few. */
  private async findCompletedContests(where: Prisma.ContestWhereInput, newest: Pick<Prisma.ContestFindManyArgs, 'orderBy' | 'take'> = {}): Promise<FinalContest[]> {
    const rows = await this.prisma.contest.findMany({
      ...newest,
      where: { ...where, status: ContestStatus.COMPLETED },
      select: {
        id: true,
        name: true,
        contestType: true,
        endsAt: true,
        championshipYear: true,
        // A contest's Season names its sports league (#2014).
        sportLeagueSeason: { select: { sportLeague: { select: { name: true } } } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      contestType: row.contestType,
      sportLeagueName: row.sportLeagueSeason.sportLeague.name,
      completedAt: row.endsAt,
      championshipYear: row.championshipYear,
    }));
  }

  async countContestEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const rows = await this.prisma.contestEntry.groupBy({
      by: ['contestId'],
      where: { contestId: { in: [...contestIds] } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.contestId, row._count._all]));
  }

  async findOpenHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]> {
    const rows = await this.prisma.contest.findMany({
      ...openHistoryContests(leagueId, closedYears),
      select: {
        ...OPEN_RUN_SELECT,
        squadFinishes: { orderBy: [{ place: 'asc' }, { squadId: 'asc' }], select: { squadId: true, place: true, tiedCount: true, rankedEntryCount: true } },
      },
    });
    const [parts, previousSeasons] = await Promise.all([trophyContestPartsOf(this.prisma, rows), previousSeasonsOf(this.prisma, rows)]);
    return rows.flatMap((row): HistoryContest[] => {
      const part = parts.get(row.id);
      if (part === undefined) return [];
      return [{
        ...openRunOf(row, part),
        contestId: row.id,
        previousSeasonId: previousSeasons.get(part.season.id) ?? null,
        rankedEntryCount: row.squadFinishes.at(0)?.rankedEntryCount ?? 0,
        trophy: trophyOf(row.contestType, part),
        finishes: row.squadFinishes.map(({ squadId, place, tiedCount }) => ({ squadId, place, tiedCount })),
      }];
    });
  }

  async findOpenTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]> {
    const runs = await this.openTrophyRuns(leagueId, closedYears);
    const winners = runs.length === 0 ? [] : await this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: runs.map((run) => run.id) }, place: 1 },
      orderBy: { squadId: 'asc' },
      select: { contestId: true, squadId: true },
    });
    const winnerIds = winnersByRun(runs, winners);
    return runs.map((run) => ({ ...run, winnerSquadIds: winnerIds.get(run.id) ?? [] }));
  }

  async findOpenSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]> {
    const runs = await this.openTrophyRuns(leagueId, closedYears);
    // Every finish of a contest carries how many entries were ranked in it, so a 1st place's says it where the squad has none.
    const finishes = runs.length === 0 ? [] : await this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: runs.map((run) => run.id) }, OR: [{ place: 1 }, { squadId }] },
      orderBy: { squadId: 'asc' },
      select: { contestId: true, squadId: true, place: true, tiedCount: true, rankedEntryCount: true },
    });
    const rankedEntryCounts = new Map(finishes.map((finish) => [finish.contestId, finish.rankedEntryCount]));
    const own = new Map(finishes.filter((finish) => finish.squadId === squadId).map(({ contestId, place, tiedCount }) => [contestId, { place, tiedCount }]));
    const winnerIds = winnersByRun(runs, finishes.filter((finish) => finish.place === 1));
    return runs.map((run) => ({ ...run, contestId: run.id, winnerSquadIds: winnerIds.get(run.id) ?? [], rankedEntryCount: rankedEntryCounts.get(run.id) ?? 0, squadFinish: own.get(run.id) ?? null }));
  }

  /** The open years' contests that earn a trophy, which is `trophyKeyOf`'s to say, so a caller reads finishes only of those that do. */
  private async openTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<Array<Omit<TrophyRun, 'winnerSquadIds'>>> {
    const rows = await this.prisma.contest.findMany({ ...openHistoryContests(leagueId, closedYears), select: OPEN_RUN_SELECT });
    const parts = await trophyContestPartsOf(this.prisma, rows);
    return rows.flatMap((row) => {
      const part = parts.get(row.id);
      const trophy = part === undefined ? null : trophyOf(row.contestType, part);
      return part === undefined || trophy === null ? [] : [{ ...openRunOf(row, part), trophy }];
    });
  }
}

/** The squads in 1st place of each run, in the order their finishes came. */
function winnersByRun(runs: ReadonlyArray<{ id: string }>, wins: ReadonlyArray<{ contestId: string; squadId: string }>): ReadonlyMap<string, string[]> {
  const winnerIds = new Map(runs.map((run): [string, string[]] => [run.id, []]));
  for (const { contestId, squadId } of wins) winnerIds.get(contestId)?.push(squadId);
  return winnerIds;
}

/** The league's completed contests History works from, squares aside, of every year but the closed ones named, in the order they settled. */
function openHistoryContests(leagueId: string, closedYears: readonly number[]) {
  return {
    where: { leagueId, status: ContestStatus.COMPLETED, contestType: { not: ContestType.SQUARES }, championshipYear: { notIn: [...closedYears] } },
    orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
  } satisfies Prisma.ContestFindManyArgs;
}

/** What names, dates and orders an open year's contest in History. */
const OPEN_RUN_SELECT = { ...TROPHY_CONTEST_PARTS_SELECT, name: true, endsAt: true, settledAt: true } as const satisfies Prisma.ContestSelect;

function openRunOf(row: Prisma.ContestGetPayload<{ select: typeof OPEN_RUN_SELECT }>, part: TrophyContestParts): Omit<TrophyRun, 'trophy' | 'winnerSquadIds'> {
  if (row.settledAt === null) throw new Error(`Contest ${row.id} is completed but has no settled time.`);
  return {
    id: row.id,
    name: row.name,
    contestType: row.contestType,
    sportLeagueId: part.sportLeagueId,
    sportLeagueName: part.sportLeagueName,
    season: part.season,
    completedAt: row.endsAt,
    settledAt: row.settledAt,
  };
}

/** The perpetual trophy a contest is a run of, by `trophyKeyOf`; null for none, as for a contest made from no setup. */
function trophyOf(contestType: ContestType, { template, slotDefinitions, event }: TrophyContestParts): HistoryContestTrophy | null {
  if (template === null) return null;
  const key = trophyKeyOf({ templateId: template.id, coverageMode: template.coverageMode, contestType, slotDefinitions });
  return key === null ? null : { key, setupName: template.name, soleSlotName: soleItem(slotDefinitions)?.name ?? null, event };
}

/**
 * Went final at or after the moment: its end, or for a contest with no end the time it settled,
 * as the history list dates a contest.
 */
function wentFinalSince(since: Date): Prisma.ContestWhereInput {
  return { OR: [{ endsAt: { gte: since } }, { endsAt: null, settledAt: { gte: since } }] };
}
