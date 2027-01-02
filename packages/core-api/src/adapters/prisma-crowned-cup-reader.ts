/**
 * Prisma adapter for the CrownedCupReader port (#3971): a league's crowned cups, from the rows
 * their crownings wrote and no others. A cup's name comes from the four parts the crowning copied,
 * so no Season, sports league or cup definition is read.
 */

import type { Prisma } from '@prisma/client';
import type { CrownedCup, CrownedCupChampions, CrownedCupReader, CrownedCupRecord, CrownedCupResults, CrownedCupSquadPoints, CrownedCupSquadRow, CrownedCupStandings } from '@poolmaster/shared/db';
import { CupStatus, CupTrophy } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

const CROWNED_CUP_SELECT = {
  id: true,
  sportLeagueId: true,
  crownedChampionshipYear: true,
  crownedSportLeagueName: true,
  crownedNameKind: true,
  crownedProperName: true,
} as const satisfies Prisma.CupSelect;

const STANDING_SELECT = {
  squadId: true,
  position: true,
  displayPosition: true,
  points: true,
  wins: true,
  podiums: true,
  contestsCounted: true,
  trophy: true,
} as const satisfies Prisma.CupStandingSelect;

const CONTEST_SELECT = { id: true, contestId: true, contestName: true, contestType: true, endedAt: true } as const satisfies Prisma.CupContestSelect;

type CrownedCupRow = Prisma.CupGetPayload<{ select: typeof CROWNED_CUP_SELECT }>;

/** A league's crowned cups that hold a contest. */
function crownedCupsOf(leagueId: string) {
  return { leagueId, status: CupStatus.CROWNED, contests: { some: {} } } as const satisfies Prisma.CupWhereInput;
}

/** A crowned cup by its copied name; the database holds the year, sports league and kind of every crowned cup, so one without is a broken row. */
function toCrownedCup(row: CrownedCupRow): CrownedCup {
  if (row.crownedChampionshipYear === null || row.crownedSportLeagueName === null || row.crownedNameKind === null) {
    throw new Error(`Cup ${row.id} is crowned without the parts of its name.`);
  }
  return {
    id: row.id,
    sportLeagueId: row.sportLeagueId,
    championshipYear: row.crownedChampionshipYear,
    sportLeagueName: row.crownedSportLeagueName,
    nameKind: row.crownedNameKind,
    properName: row.crownedProperName,
  };
}

export class PrismaCrownedCupReader implements CrownedCupReader {
  constructor(private readonly prisma: ClientFor<'cups'>) {}

  async findCupsOfYear(leagueId: string, championshipYear: number): Promise<CrownedCupRecord[]> {
    const rows = await this.prisma.cup.findMany({
      where: { ...crownedCupsOf(leagueId), crownedChampionshipYear: championshipYear },
      orderBy: { id: 'asc' },
      select: {
        ...CROWNED_CUP_SELECT,
        crownedAt: true,
        standings: { orderBy: [{ position: 'asc' }, { squadId: 'asc' }], select: STANDING_SELECT },
        contests: {
          orderBy: [{ firstEventStartsAt: 'asc' }, { id: 'asc' }],
          select: {
            ...CONTEST_SELECT,
            firstEventStartsAt: true,
            standings: { orderBy: [{ place: 'asc' }, { cupStandingId: 'asc' }], select: { place: true, points: true, standing: { select: { squadId: true } } } },
          },
        },
      },
    });
    return rows.map(({ standings, contests, crownedAt, ...row }) => {
      if (crownedAt === null) throw new Error(`Cup ${row.id} is crowned without a crowning time.`);
      return {
        cup: toCrownedCup(row),
        crownedAt,
        standings,
        contests: contests.map(({ standings: finishes, ...contest }) => ({
          ...contest,
          finishes: finishes.map(({ standing, ...finish }) => ({ squadId: standing.squadId, ...finish })),
        })),
      };
    });
  }

  async findStandingsOfYear(leagueId: string, championshipYear: number): Promise<CrownedCupStandings[]> {
    const rows = await this.prisma.cup.findMany({
      where: { ...crownedCupsOf(leagueId), crownedChampionshipYear: championshipYear },
      orderBy: { id: 'asc' },
      select: { ...CROWNED_CUP_SELECT, standings: { orderBy: [{ position: 'asc' }, { squadId: 'asc' }], select: STANDING_SELECT } },
    });
    const contestsCounted = await this.countCountedContests(rows.map((row) => row.id));
    return rows.map(({ standings, ...row }) => ({ cup: toCrownedCup(row), contestsCounted: contestsCounted.get(row.id) ?? 0, standings }));
  }

  async findChampions(leagueId: string): Promise<CrownedCupChampions[]> {
    const rows = await this.prisma.cup.findMany({
      where: crownedCupsOf(leagueId),
      orderBy: { id: 'asc' },
      select: { ...CROWNED_CUP_SELECT, standings: { where: { trophy: CupTrophy.CHAMPION }, orderBy: { squadId: 'asc' }, select: { squadId: true } } },
    });
    const contestsCounted = await this.countCountedContests(rows.map((row) => row.id));
    return rows.map(({ standings, ...row }) => ({
      cup: toCrownedCup(row),
      contestsCounted: contestsCounted.get(row.id) ?? 0,
      championSquadIds: standings.map((standing) => standing.squadId),
    }));
  }

  async findSquadCupsOfYear(leagueId: string, squadId: string, championshipYear: number): Promise<CrownedCupSquadRow[]> {
    return this.squadRowsWhere({ ...crownedCupsOf(leagueId), crownedChampionshipYear: championshipYear }, squadId);
  }

  async findSquadCups(leagueId: string, squadId: string): Promise<CrownedCupSquadRow[]> {
    return this.squadRowsWhere(crownedCupsOf(leagueId), squadId);
  }

  async findSquadPoints({ leagueId, cupId }: { leagueId: string; cupId: string }, squadId: string): Promise<CrownedCupSquadPoints | null> {
    const row = await this.prisma.cup.findUnique({
      where: { id: cupId, leagueId, status: CupStatus.CROWNED },
      select: {
        ...CROWNED_CUP_SELECT,
        standings: { where: { squadId }, select: { points: true } },
        contests: {
          // A contest nobody placed in had no result: it counts for no squad and is none's miss.
          where: { standings: { some: {} } },
          orderBy: [{ endedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
          select: { ...CONTEST_SELECT, rankedEntryCount: true, standings: { where: { standing: { squadId } }, select: { place: true, tiedCount: true, points: true } } },
        },
      },
    });
    if (row === null) return null;
    const { standings, contests, ...cup } = row;
    return {
      cup: toCrownedCup(cup),
      points: standings.at(0)?.points ?? 0,
      contests: contests.map(({ standings: finishes, rankedEntryCount, ...contest }) => {
        const finish = finishes.at(0);
        return { ...contest, finish: finish === undefined ? null : { ...finish, rankedEntryCount } };
      }),
    };
  }

  async findYearOf(cupId: string): Promise<number | null> {
    const row = await this.prisma.cup.findUnique({ where: { id: cupId }, select: { crownedChampionshipYear: true } });
    return row?.crownedChampionshipYear ?? null;
  }

  async findCrowningResults(cupId: string): Promise<CrownedCupResults | null> {
    const row = await this.prisma.cup.findUnique({
      where: { id: cupId, status: CupStatus.CROWNED },
      select: {
        crownedPointsProfileId: true,
        contests: {
          where: { contestId: { not: null } },
          select: { contestId: true, rankedEntryCount: true, standings: { select: { place: true, tiedCount: true, points: true, standing: { select: { squadId: true } } } } },
        },
      },
    });
    if (row === null) return null;
    // A database check sets the profile with CROWNED, so one without is a broken row.
    if (row.crownedPointsProfileId === null) throw new Error(`Cup ${cupId} is crowned without a points profile.`);
    return {
      pointsProfileId: row.crownedPointsProfileId,
      contests: row.contests.flatMap(({ contestId, rankedEntryCount, standings }) => (contestId === null ? [] : [{
        contestId,
        rankedEntryCount,
        finishes: standings.map(({ standing, ...finish }) => ({ squadId: standing.squadId, ...finish })),
      }])),
    };
  }

  /** The squad's row of each crowned cup the fixed where picks: three statements however many cups. */
  private async squadRowsWhere(where: Prisma.CupWhereInput, squadId: string): Promise<CrownedCupSquadRow[]> {
    const rows = await this.prisma.cup.findMany({
      where,
      orderBy: { id: 'asc' },
      select: { ...CROWNED_CUP_SELECT, standings: { where: { squadId }, select: STANDING_SELECT } },
    });
    if (rows.length === 0) return [];
    const cupIds = rows.map((row) => row.id);
    const [places, contestsCounted] = await Promise.all([
      // How many squads hold each place: the field and the ties.
      this.prisma.cupStanding.groupBy({ by: ['cupId', 'position'], where: { cupId: { in: cupIds } }, _count: { _all: true } }),
      this.countCountedContests(cupIds),
    ]);
    return rows.map(({ standings, ...row }): CrownedCupSquadRow => {
      const ofCup = places.filter((place) => place.cupId === row.id);
      const own = standings.at(0);
      return {
        cup: toCrownedCup(row),
        contestsCounted: contestsCounted.get(row.id) ?? 0,
        squadCount: ofCup.reduce((sum, place) => sum + place._count._all, 0),
        standing: own === undefined ? null : ownRow(own, ofCup.some((place) => place.position === own.position && place._count._all > 1)),
      };
    });
  }

  /** How many contests counted in each cup (somebody placed in it), by cup; a cup with none is left out. */
  private async countCountedContests(cupIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (cupIds.length === 0) return new Map();
    const rows = await this.prisma.cupContest.groupBy({ by: ['cupId'], where: { cupId: { in: [...cupIds] }, standings: { some: {} } }, _count: { _all: true } });
    return new Map(rows.map((row) => [row.cupId, row._count._all]));
  }
}

/** The asked squad's own standing, without the id the caller asked by. */
function ownRow({ squadId: _squadId, ...standing }: Prisma.CupStandingGetPayload<{ select: typeof STANDING_SELECT }>, tied: boolean): NonNullable<CrownedCupSquadRow['standing']> {
  return { ...standing, tied };
}
