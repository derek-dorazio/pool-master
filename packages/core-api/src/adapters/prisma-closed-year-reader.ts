/**
 * Prisma adapter for the ClosedYearReader port (#3971): a league's closed championship years, from
 * the rows their closes wrote and no others.
 */

import type { Prisma } from '@prisma/client';
import type { ClosedYearChampions, ClosedYearChampionship, ClosedYearReader, ClosedYearSquadRow, LeagueChampionshipYearKey } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

const STANDING_SELECT = {
  position: true,
  displayPosition: true,
  points: true,
  placeCounts: true,
  played: true,
} as const satisfies Prisma.LeagueChampionshipYearStandingSelect;

export class PrismaClosedYearReader implements ClosedYearReader {
  constructor(private readonly prisma: ClientFor<'championship'>) {}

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
      wasPlayed: row.standings.some((standing) => standing.played > 0),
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

  async findFrozenProfiles({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<{ platformPointsProfileId: string; platformChampionshipProfileId: string } | null> {
    return this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { platformPointsProfileId: true, platformChampionshipProfileId: true },
    });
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
