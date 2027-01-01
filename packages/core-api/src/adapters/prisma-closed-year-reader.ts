/**
 * Prisma adapter for the ClosedYearReader port (#3971): a league's closed championship years, from
 * the rows their closes wrote and no others.
 */

import type { Prisma } from '@prisma/client';
import type { ClosedYearChampions, ClosedYearChampionship, ClosedYearContest, ClosedYearReader, ClosedYearSquadContest, ClosedYearSquadRow, ContestTypeDefinitionReader, FinishedContest, HistoryContest, HistoryContestTrophy, LeagueChampionshipYearKey, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount, isPlacedInChampionship, rankingContestTypes, type EventNameFields } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

const STANDING_SELECT = {
  position: true,
  displayPosition: true,
  points: true,
  placeCounts: true,
  played: true,
} as const satisfies Prisma.LeagueChampionshipYearStandingSelect;

const FINISHED_CONTEST_SELECT = {
  id: true,
  contestId: true,
  contestName: true,
  contestType: true,
  sportLeagueName: true,
  endedAt: true,
  settledAt: true,
  entryCount: true,
  rankedEntryCount: true,
} as const satisfies Prisma.LeagueChampionshipYearContestSelect;

const CONTEST_SELECT = {
  ...FINISHED_CONTEST_SELECT,
  championshipCount: true,
} as const satisfies Prisma.LeagueChampionshipYearContestSelect;

/** The finishes that won a contest: 1st place, several on a tie. */
const WON = { outcome: ClosedYearFinishOutcome.PLACED, place: 1 } as const satisfies Prisma.LeagueChampionshipYearContestFinishWhereInput;

/** A contest's winning finishes and the squad's own. */
function wonOrOwnFinishes(squadId: string | null) {
  return {
    where: { outcome: ClosedYearFinishOutcome.PLACED, OR: [{ place: 1 }, ...(squadId === null ? [] : [{ squadId }])] },
    orderBy: { squadId: 'asc' },
    select: { squadId: true, place: true, tiedCount: true, points: true },
  } as const satisfies Prisma.LeagueChampionshipYearContest$finishesArgs;
}

/** What names, dates and orders a closed year's contest as a run of its trophy, and the trophy its close keyed. */
const TROPHY_RUN_SELECT = {
  id: true,
  contestName: true,
  contestType: true,
  setupName: true,
  trophyTemplateId: true,
  trophySlots: { orderBy: { sportLeagueCompetitionSlotId: 'asc' }, select: { sportLeagueCompetitionSlotId: true } },
  sportLeagueId: true,
  sportLeagueName: true,
  sportLeagueSeasonId: true,
  seasonName: true,
  eventName: true,
  eventWeekNumber: true,
  soleSlotName: true,
  endedAt: true,
  settledAt: true,
  leagueChampionshipYear: { select: { championshipYear: true } },
} as const satisfies Prisma.LeagueChampionshipYearContestSelect;

const HISTORY_CONTEST_SELECT = {
  ...TROPHY_RUN_SELECT,
  contestId: true,
  previousSeasonId: true,
  rankedEntryCount: true,
  finishes: { where: { outcome: ClosedYearFinishOutcome.PLACED }, orderBy: [{ place: 'asc' }, { squadId: 'asc' }], select: { squadId: true, place: true, tiedCount: true } },
} as const satisfies Prisma.LeagueChampionshipYearContestSelect;

export class PrismaClosedYearReader implements ClosedYearReader {
  constructor(private readonly prisma: ClientFor<'championship'>, private readonly typeDefinitions: ContestTypeDefinitionReader) {}

  async findYearNumbers(leagueId: string): Promise<number[]> {
    const rows = await this.prisma.leagueChampionshipYear.findMany({ where: { leagueId }, orderBy: { championshipYear: 'desc' }, select: { championshipYear: true } });
    return rows.map((row) => row.championshipYear);
  }

  async findChampionship({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<ClosedYearChampionship | null> {
    const year = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: {
        id: true,
        cupName: true,
        standings: { select: { squadId: true, ...STANDING_SELECT }, orderBy: [{ position: 'asc' }, { squadId: 'asc' }] },
      },
    });
    if (year === null) return null;
    const contestsCounted = await this.countCountedContests([year.id]);
    return { championshipYear, cupName: year.cupName, contestsCounted: contestsCounted.get(year.id) ?? 0, standings: year.standings };
  }

  async findChampions(leagueId: string): Promise<ClosedYearChampions[]> {
    // 1st place alone answers both questions. The close ranks by points, then 1sts, then 2nds, so
    // whoever played is ahead of, or level with, a squad that did not: with no 1st-placed squad
    // that played, nobody did.
    const rows = await this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId },
      orderBy: { championshipYear: 'desc' },
      select: { championshipYear: true, standings: { where: { position: 1 }, orderBy: { squadId: 'asc' }, select: { squadId: true, points: true, played: true } } },
    });
    return rows.map((row) => ({
      championshipYear: row.championshipYear,
      wasPlayed: row.standings.some((standing) => isPlacedInChampionship(standing)),
      championSquadIds: row.standings.filter((standing) => standing.points > 0).map((standing) => standing.squadId),
    }));
  }

  async findSquadYear({ leagueId, championshipYear }: LeagueChampionshipYearKey, squadId: string): Promise<ClosedYearSquadRow | null> {
    return (await this.squadRowsWhere({ leagueId, championshipYear }, squadId)).at(0) ?? null;
  }

  async findSquadYears(leagueId: string, squadId: string): Promise<ClosedYearSquadRow[]> {
    return this.squadRowsWhere({ leagueId }, squadId);
  }

  async findSquadPlaces(leagueId: string, squadId: string, championshipYears: readonly number[]): Promise<number[]> {
    if (championshipYears.length === 0) return [];
    const rows = await this.prisma.leagueChampionshipYearContestFinish.findMany({
      where: {
        squadId,
        outcome: ClosedYearFinishOutcome.PLACED,
        yearContest: { leagueChampionshipYear: { leagueId, championshipYear: { in: [...championshipYears] } } },
      },
      select: { place: true },
    });
    return rows.flatMap((row) => row.place ?? []);
  }

  async findContests({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<ClosedYearContest[] | null> {
    const year = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { contests: { select: { ...CONTEST_SELECT, finishes: { where: WON, orderBy: { squadId: 'asc' }, select: { squadId: true } } } } },
    });
    return year === null ? null : year.contests.map(({ finishes, ...row }) => ({ ...toClosedYearContest(row, this.typeDefinitions), winnerSquadIds: finishes.map((finish) => finish.squadId) }));
  }

  async findFinishedContests({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<FinishedContest[] | null> {
    const year = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { contests: { select: FINISHED_CONTEST_SELECT } },
    });
    return year?.contests.map((row) => toFinishedContest(row, this.typeDefinitions)) ?? null;
  }

  async findSquadCountedContests(key: LeagueChampionshipYearKey, squadId: string, place: number | null): Promise<ClosedYearSquadContest[] | null> {
    return this.squadContestsOfYear(key, squadId, {
      championshipCount: ContestResultCount.COUNTED,
      finishes: { some: { squadId, outcome: ClosedYearFinishOutcome.PLACED, ...(place !== null && { place }) } },
    });
  }

  async findSquadEnteredContests(key: LeagueChampionshipYearKey, squadId: string): Promise<ClosedYearSquadContest[] | null> {
    return this.squadContestsOfYear(key, squadId, { finishes: { some: { squadId } } });
  }

  async findSquadLatestContests(key: LeagueChampionshipYearKey, squadId: string, limit: number): Promise<ClosedYearSquadContest[] | null> {
    return this.squadContestsOfYear(key, squadId, { finishes: { some: { squadId } } }, { orderBy: [{ settledAt: 'desc' }, { contestName: 'asc' }, { id: 'asc' }], take: limit });
  }

  async findContestsFinalSince(leagueId: string, championshipYears: readonly number[], since: Date, squadId: string | null): Promise<ClosedYearSquadContest[]> {
    if (championshipYears.length === 0) return [];
    const rows = await this.prisma.leagueChampionshipYearContest.findMany({
      where: {
        leagueChampionshipYear: { leagueId, championshipYear: { in: [...championshipYears] } },
        OR: [{ endedAt: { gte: since } }, { endedAt: null, settledAt: { gte: since } }],
      },
      select: { ...CONTEST_SELECT, finishes: wonOrOwnFinishes(squadId) },
    });
    return rows.map((row) => toClosedYearSquadContest(row, squadId, this.typeDefinitions));
  }

  async findYearsWithContests(leagueId: string): Promise<number[]> {
    const rows = await this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId, contests: { some: {} } },
      orderBy: { championshipYear: 'desc' },
      select: { championshipYear: true },
    });
    return rows.map((row) => row.championshipYear);
  }

  async findHistoryContests(leagueId: string, championshipYears: readonly number[]): Promise<HistoryContest[]> {
    if (championshipYears.length === 0) return [];
    const rows = await this.prisma.leagueChampionshipYearContest.findMany({
      where: { leagueChampionshipYear: { leagueId, championshipYear: { in: [...championshipYears] } }, contestType: { in: rankingContestTypes(this.typeDefinitions.allDefinitions()) } },
      orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
      select: HISTORY_CONTEST_SELECT,
    });
    return rows.map(toHistoryContest);
  }

  async findTrophyRuns(leagueId: string, championshipYears: readonly number[]): Promise<TrophyRun[]> {
    if (championshipYears.length === 0) return [];
    const rows = await this.prisma.leagueChampionshipYearContest.findMany({
      ...trophyRunsOf(leagueId, championshipYears),
      select: { ...TROPHY_RUN_SELECT, finishes: { where: WON, orderBy: { squadId: 'asc' }, select: { squadId: true } } },
    });
    return rows.flatMap((row): TrophyRun[] => {
      const trophy = trophyOf(row);
      return trophy === null ? [] : [{ ...trophyRunFactsOf(row), trophy, winnerSquadIds: row.finishes.map((finish) => finish.squadId) }];
    });
  }

  async findSquadTrophyRuns(leagueId: string, squadId: string, championshipYears: readonly number[]): Promise<SquadTrophyRun[]> {
    if (championshipYears.length === 0) return [];
    const rows = await this.prisma.leagueChampionshipYearContest.findMany({
      ...trophyRunsOf(leagueId, championshipYears),
      select: { ...TROPHY_RUN_SELECT, contestId: true, rankedEntryCount: true, finishes: { where: { outcome: ClosedYearFinishOutcome.PLACED, OR: [WON, { squadId }] }, orderBy: { squadId: 'asc' }, select: { squadId: true, place: true, tiedCount: true } } },
    });
    return rows.flatMap((row): SquadTrophyRun[] => {
      const trophy = trophyOf(row);
      const own = row.finishes.find((finish) => finish.squadId === squadId);
      return trophy === null ? [] : [{
        ...trophyRunFactsOf(row),
        contestId: row.contestId,
        trophy,
        winnerSquadIds: row.finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId),
        rankedEntryCount: row.rankedEntryCount,
        squadFinish: own === undefined ? null : { place: placed(own.place), tiedCount: placed(own.tiedCount) },
      }];
    });
  }

  /** The contests of the closed year a fixed where picks for a squad, null when the league has not closed it; `newest` orders them and stops at the first few. */
  private async squadContestsOfYear(
    { leagueId, championshipYear }: LeagueChampionshipYearKey,
    squadId: string,
    where: Prisma.LeagueChampionshipYearContestWhereInput,
    newest: Pick<Prisma.LeagueChampionshipYear$contestsArgs, 'orderBy' | 'take'> = {},
  ): Promise<ClosedYearSquadContest[] | null> {
    const year = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { contests: { ...newest, where, select: { ...CONTEST_SELECT, finishes: wonOrOwnFinishes(squadId) } } },
    });
    return year === null ? null : year.contests.map((row) => toClosedYearSquadContest(row, squadId, this.typeDefinitions));
  }

  /** The squad's row of each closed year the fixed where picks, newest first: three statements however many years. */
  private async squadRowsWhere(where: Prisma.LeagueChampionshipYearWhereInput, squadId: string): Promise<ClosedYearSquadRow[]> {
    const years = await this.prisma.leagueChampionshipYear.findMany({
      where,
      orderBy: { championshipYear: 'desc' },
      select: { id: true, championshipYear: true, cupName: true, standings: { where: { squadId }, select: STANDING_SELECT } },
    });
    if (years.length === 0) return [];
    const yearIds = years.map((year) => year.id);
    const [places, contestsCounted] = await Promise.all([
      // How many squads hold each place, and its points: the field, the ties and 1st's points.
      this.prisma.leagueChampionshipYearStanding.groupBy({
        by: ['leagueChampionshipYearId', 'position'],
        where: { leagueChampionshipYearId: { in: yearIds } },
        _count: { _all: true },
        _max: { points: true },
      }),
      this.countCountedContests(yearIds),
    ]);
    return years.map((year): ClosedYearSquadRow => {
      const ofYear = places.filter((place) => place.leagueChampionshipYearId === year.id);
      const standing = year.standings.at(0);
      return {
        championshipYear: year.championshipYear,
        cupName: year.cupName,
        contestsCounted: contestsCounted.get(year.id) ?? 0,
        squadCount: ofYear.reduce((sum, place) => sum + place._count._all, 0),
        leaderPoints: Math.max(0, ...ofYear.map((place) => place._max.points ?? 0)),
        standing: standing === undefined ? null : {
          ...standing,
          tied: ofYear.some((place) => place.position === standing.position && place._count._all > 1),
        },
      };
    });
  }

  /** How many contests counted in each closed year's championship, by year row; a year with none is left out. */
  private async countCountedContests(yearIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const rows = await this.prisma.leagueChampionshipYearContest.groupBy({
      by: ['leagueChampionshipYearId'],
      where: { leagueChampionshipYearId: { in: [...yearIds] }, championshipCount: ContestResultCount.COUNTED },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.leagueChampionshipYearId, row._count._all]));
  }
}

/** The contests of the closed years that their close keyed to a trophy, in the order they settled. */
function trophyRunsOf(leagueId: string, championshipYears: readonly number[]) {
  return {
    where: { leagueChampionshipYear: { leagueId, championshipYear: { in: [...championshipYears] } }, trophyTemplateId: { not: null } },
    orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
  } satisfies Prisma.LeagueChampionshipYearContestFindManyArgs;
}

type ContestRow = Prisma.LeagueChampionshipYearContestGetPayload<{ select: typeof CONTEST_SELECT }>;
type SquadContestRow = Prisma.LeagueChampionshipYearContestGetPayload<{ select: typeof CONTEST_SELECT & { finishes: ReturnType<typeof wonOrOwnFinishes> } }>;
type FinishedContestRow = Prisma.LeagueChampionshipYearContestGetPayload<{ select: typeof FINISHED_CONTEST_SELECT }>;
type TrophyRunRow = Prisma.LeagueChampionshipYearContestGetPayload<{ select: typeof TROPHY_RUN_SELECT }>;
type HistoryContestRow = Prisma.LeagueChampionshipYearContestGetPayload<{ select: typeof HISTORY_CONTEST_SELECT }>;

function toFinishedContest({ contestName, endedAt, settledAt, ...row }: FinishedContestRow, typeDefinitions: ContestTypeDefinitionReader): FinishedContest {
  return { ...row, typeDefinition: typeDefinitions.definitionOf(row.contestType), name: contestName, completedAt: endedAt ?? settledAt };
}

function toClosedYearContest({ championshipCount, ...row }: ContestRow, typeDefinitions: ContestTypeDefinitionReader): Omit<ClosedYearContest, 'winnerSquadIds'> {
  return { ...toFinishedContest(row, typeDefinitions), championshipCount };
}

function toClosedYearSquadContest({ finishes, ...row }: SquadContestRow, squadId: string | null, typeDefinitions: ContestTypeDefinitionReader): ClosedYearSquadContest {
  const own = finishes.find((finish) => finish.squadId === squadId);
  return {
    ...toClosedYearContest(row, typeDefinitions),
    winnerSquadIds: finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId),
    squadFinish: own === undefined ? null : { place: placed(own.place), tied: placed(own.tiedCount) > 1, points: placed(own.points) },
  };
}

/** A column of a PLACED finish, which the database checks is set. */
function placed(value: number | null): number {
  if (value === null) throw new Error('A placed finish of a closed year has no place, tie count or points.');
  return value;
}

/** What a saved contest states beside its trophy and its places, for both reads of trophy runs. */
function trophyRunFactsOf(row: TrophyRunRow): Omit<TrophyRun, 'trophy' | 'winnerSquadIds'> {
  return {
    id: row.id,
    name: row.contestName,
    contestType: row.contestType,
    sportLeagueId: row.sportLeagueId,
    sportLeagueName: row.sportLeagueName,
    season: { id: row.sportLeagueSeasonId, name: row.seasonName, championshipYear: row.leagueChampionshipYear.championshipYear },
    completedAt: row.endedAt,
    settledAt: row.settledAt,
  };
}

/** The trophy the contest's close keyed it to, named as it was then; null for none. */
function trophyOf(row: TrophyRunRow): HistoryContestTrophy | null {
  return row.trophyTemplateId === null || row.setupName === null ? null : {
    key: { templateId: row.trophyTemplateId, slotDefinitionIds: row.trophySlots.map((slot) => slot.sportLeagueCompetitionSlotId) },
    setupName: row.setupName,
    soleSlotName: row.soleSlotName,
    event: closedEventNameOf(row),
  };
}

function toHistoryContest(row: HistoryContestRow): HistoryContest {
  return {
    ...trophyRunFactsOf(row),
    contestId: row.contestId,
    previousSeasonId: row.previousSeasonId,
    rankedEntryCount: row.rankedEntryCount,
    trophy: trophyOf(row),
    finishes: row.finishes.map(({ squadId, place, tiedCount }) => ({ squadId, place: placed(place), tiedCount: placed(tiedCount) })),
  };
}

/** The one event's name as the close copied it: its own, or its week of the sports league; null for no single event. */
function closedEventNameOf({ eventName, eventWeekNumber, sportLeagueName }: Pick<HistoryContestRow, 'eventName' | 'eventWeekNumber' | 'sportLeagueName'>): EventNameFields | null {
  if (eventName !== null) return { name: eventName, weekName: null };
  return eventWeekNumber === null ? null : { name: null, weekName: { league: sportLeagueName, weekNumber: eventWeekNumber } };
}
