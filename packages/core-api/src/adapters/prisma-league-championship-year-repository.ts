/**
 * Prisma adapter for the LeagueChampionshipYearRepository port (#2021): a league's closed
 * championship years and what still holds a year open.
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  ChampionshipYearState,
  ClosedChampionshipYear,
  LeagueChampionshipYearKey,
  LeagueChampionshipYearRepository,
  LeagueChampionshipYearStandingRow,
} from '@poolmaster/shared/db';
import { type BackgroundJobRequest, type ChampionshipCalendarInput, ContestStatus, CupStatus, NOT_OVER_SEASON_SLOT_STATUSES } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { neverOpeningDraft } from './never-opening-draft';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';

/** A Season slot still to play: neither finished nor called off. */
const UNFINISHED_SLOT_STATUSES = NOT_OVER_SEASON_SLOT_STATUSES;

/**
 * The Season slots the calendar names as holding a league's championship year open: still to play,
 * in the given Seasons, and either synced or a test slot one of the league's counted contests
 * covers. The year close itself reads the Season phases' status (#2158), which these slots move.
 */
function unfinishedYearSlotsWhere(counted: Prisma.ContestWhereInput, season: Prisma.SportLeagueSeasonWhereInput): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    status: { in: [...UNFINISHED_SLOT_STATUSES] },
    season,
    OR: [{ isTestData: false }, { contestSlots: { some: { contest: counted } } }],
  };
}

export class PrismaLeagueChampionshipYearRepository implements LeagueChampionshipYearRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findClosedYears(leagueId: string): Promise<ClosedChampionshipYear[]> {
    return this.prisma.leagueChampionshipYear.findMany({
      where: { leagueId },
      select: {
        championshipYear: true,
        closedAt: true,
        platformPointsProfileId: true,
        platformChampionshipProfileId: true,
        standings: { select: { squadId: true, position: true, displayPosition: true, points: true }, orderBy: [{ position: 'asc' }, { squadId: 'asc' }] },
      },
      orderBy: { championshipYear: 'desc' },
    });
  }

  async isClosed({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<boolean> {
    const row = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { id: true },
    });
    return row !== null;
  }

  async readCalendarInput(leagueId: string, now: Date): Promise<ChampionshipCalendarInput> {
    const counted = { leagueId, NOT: neverOpeningDraft(now, leagueId) };
    // The years come grouped, so finished contests are never read row by row; only the year's
    // unfinished contests are, which settle away.
    const [seasons, unfinished, closedRows, currentSeasons] = await Promise.all([
      this.prisma.contest.groupBy({ by: ['championshipYear', 'sportLeagueSeasonId'], where: counted, orderBy: [{ championshipYear: 'asc' }, { sportLeagueSeasonId: 'asc' }] }),
      this.prisma.contest.findMany({
        where: { ...counted, status: { not: ContestStatus.COMPLETED } },
        select: { id: true, name: true, status: true, championshipYear: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.leagueChampionshipYear.findMany({ where: { leagueId }, select: { championshipYear: true } }),
      // Every active sport league's, not only this league's: a league with no contests has none of its own.
      // An active league with no current Season yet adds no year.
      this.prisma.sportLeague.findMany({
        where: { isActive: true },
        select: { currentSeason: { select: { championshipYear: true } } },
      }),
    ]);
    const closedYears = closedRows.map((row) => row.championshipYear);
    const closed = new Set(closedYears);
    // The slots still to play in every open year's Seasons at once (none for no open year).
    const openSeasonIds = seasons.filter((row) => !closed.has(row.championshipYear)).map((row) => row.sportLeagueSeasonId);
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: unfinishedYearSlotsWhere(counted, { id: { in: openSeasonIds } }),
      select: {
        startsAt: true,
        endsAt: true,
        isTestData: true,
        label: true,
        season: { select: { championshipYear: true, sportLeague: { select: { id: true, name: true } } } },
        definition: { select: { key: true, name: true, slotKind: true, weekNumber: true, ...SLOT_PLACE_SELECT } },
      },
    });
    return {
      contestYears: [...new Set(seasons.map((row) => row.championshipYear))],
      unfinishedContests: unfinished,
      closedYears,
      unfinishedSlots: slots.map((slot) => {
        const place = slotPlaceOf(slot.definition);
        return {
          championshipYear: slot.season.championshipYear,
          sportLeagueId: slot.season.sportLeague.id,
          sportLeagueName: slot.season.sportLeague.name,
          phase: place.phase,
          competitionOrderIndex: place.competitionOrderIndex,
          key: slot.definition.key,
          slotKind: slot.definition.slotKind,
          weekNumber: slot.definition.weekNumber,
          name: slot.definition.name,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          isTestData: slot.isTestData,
          label: slot.label,
        };
      }),
      currentSeasonYears: currentSeasons.flatMap((row) => (row.currentSeason === null ? [] : [row.currentSeason.championshipYear])),
    };
  }

  async readYearState({ leagueId, championshipYear }: LeagueChampionshipYearKey, now: Date): Promise<ChampionshipYearState> {
    const counted = { leagueId, championshipYear, NOT: neverOpeningDraft(now, leagueId) };
    const contests = await this.prisma.contest.findMany({
      where: counted,
      select: { status: true },
    });
    // The crowning job crowns each cup once its own slots and contests are finished (#2036).
    const uncrownedCupCount = await this.prisma.cup.count({ where: { leagueId, status: CupStatus.OPEN, sportLeagueSeason: { championshipYear } } });
    return {
      contestCount: contests.length,
      unfinishedContestCount: contests.filter((contest) => contest.status !== ContestStatus.COMPLETED).length,
      uncrownedCupCount,
    };
  }

  async close({ leagueId, championshipYear }: LeagueChampionshipYearKey, closedAt: Date, standings: readonly LeagueChampionshipYearStandingRow[], jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    // The league's profiles as they stand are frozen with the close (#2035), read in the same
    // transaction so a settings save can't slip between the read and the write. The unique key
    // lets one close through; a year closed already keeps its first close and its standings
    // (#2666), which are written only with the close that made the row.
    return this.prisma.$transaction(async (tx) => {
      const league = await tx.league.findUniqueOrThrow({ where: { id: leagueId }, select: { platformPointsProfileId: true, platformChampionshipProfileId: true } });
      const { count } = await tx.leagueChampionshipYear.createMany({
        data: [{ leagueId, championshipYear, closedAt, ...league }],
        skipDuplicates: true,
      });
      if (count !== 1) return false;
      if (standings.length > 0) {
        const closed = await tx.leagueChampionshipYear.findUniqueOrThrow({ where: { leagueId_championshipYear: { leagueId, championshipYear } }, select: { id: true } });
        await tx.leagueChampionshipYearStanding.createMany({ data: standings.map((row) => ({ leagueChampionshipYearId: closed.id, ...row })) });
      }
      // The close's follow-ups (its year in review) land with it, and only with the close that made the row.
      await insertBackgroundJobs(tx, jobs);
      return true;
    });
  }

  async storeMissingStandings({ leagueId, championshipYear }: LeagueChampionshipYearKey, standings: readonly LeagueChampionshipYearStandingRow[]): Promise<boolean> {
    if (standings.length === 0) return false;
    // Only a closed year with none stored takes them, so a second run, or a race with another,
    // never adds a place; the unique key holds one row per squad either way.
    return this.prisma.$transaction(async (tx) => {
      const closed = await tx.leagueChampionshipYear.findUnique({
        where: { leagueId_championshipYear: { leagueId, championshipYear } },
        select: { id: true, _count: { select: { standings: true } } },
      });
      if (closed === null || closed._count.standings > 0) return false;
      const { count } = await tx.leagueChampionshipYearStanding.createMany({
        data: standings.map((row) => ({ leagueChampionshipYearId: closed.id, ...row })),
        skipDuplicates: true,
      });
      return count > 0;
    });
  }
}
