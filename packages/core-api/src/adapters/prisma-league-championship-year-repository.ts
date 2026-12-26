/**
 * Prisma adapter for the LeagueChampionshipYearRepository port (#2021): a league's closed
 * championship years and what still holds a year open.
 */

import type { Prisma } from '@prisma/client';
import type {
  ChampionshipYearState,
  ClosedChampionshipYear,
  LeagueChampionshipYearKey,
  LeagueChampionshipYearCloseResult,
  LeagueChampionshipYearRecord,
  LeagueChampionshipYearRepository,
  YearCloseContest,
  YearCloseSquad,
} from '@poolmaster/shared/db';
import { type BackgroundJobRequest, type ChampionshipCalendarInput, ContestStatus, CupStatus, NOT_OVER_SEASON_SLOT_STATUSES } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { neverOpeningDraft } from './never-opening-draft';
import { SLOT_END_SELECT, slotEndsByOf } from './season-slot-select';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';
import { TROPHY_CONTEST_PARTS_SELECT, trophyContestPartsOf } from './trophy-contest-parts';
import type { RepositoryClient } from '../core/repository-client';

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
  constructor(private readonly prisma: RepositoryClient) {}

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
        id: true,
        startsAt: true,
        ...SLOT_END_SELECT,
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
          id: slot.id,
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
          endsAt: slotEndsByOf(slot),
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

  async readCloseSquads(leagueId: string): Promise<YearCloseSquad[]> {
    return this.prisma.squad.findMany({ where: { leagueId }, orderBy: { id: 'asc' }, select: { id: true, name: true, status: true } });
  }

  async readCloseContests({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<YearCloseContest[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, championshipYear, status: ContestStatus.COMPLETED },
      orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
      select: {
        ...TROPHY_CONTEST_PARTS_SELECT,
        name: true,
        endsAt: true,
        settledAt: true,
        entries: { select: { squadId: true } },
        squadFinishes: { select: { squadId: true, place: true, tiedCount: true, rankedEntryCount: true }, orderBy: [{ place: 'asc' }, { squadId: 'asc' }] },
      },
    });
    const parts = await trophyContestPartsOf(this.prisma, rows);
    return rows.map((row): YearCloseContest => {
      // A contest is completed by settlement, which sets the time: one without it is a broken row.
      if (row.settledAt === null) throw new Error(`Contest ${row.id} is completed but has no settled time.`);
      const part = parts.get(row.id);
      if (part === undefined) throw new Error(`Contest ${row.id} has no trophy parts.`);
      const { season, ...rest } = part;
      return {
        id: row.id,
        name: row.name,
        contestType: row.contestType,
        ...rest,
        season: { id: season.id, name: season.name },
        endedAt: row.endsAt,
        settledAt: row.settledAt,
        entryCount: row.entries.length,
        enteredSquadIds: [...new Set(row.entries.map((entry) => entry.squadId))],
        finishes: row.squadFinishes,
      };
    });
  }

  async close({ leagueId, championshipYear }: LeagueChampionshipYearKey, closedAt: Date, record: LeagueChampionshipYearRecord, jobs: readonly BackgroundJobRequest[]): Promise<LeagueChampionshipYearCloseResult> {
    // The league's profiles are read in the same transaction as the write (#2035): the record is
    // written only while they are still the ones it was scored on, so the frozen ids and the
    // frozen points never disagree; the championship's name is copied from the same read (#3971).
    // The unique key lets one close through; a year closed already
    // keeps its first close and its record (#2666, #3971), written only with the close that made
    // the row. Each table is one multi-row insert, however many contests and squads.
    return this.prisma.$transaction(async (tx): Promise<LeagueChampionshipYearCloseResult> => {
      const league = await tx.league.findUniqueOrThrow({ where: { id: leagueId }, select: { platformPointsProfileId: true, platformChampionshipProfileId: true, cupName: true } });
      if (league.platformPointsProfileId !== record.platformPointsProfileId || league.platformChampionshipProfileId !== record.platformChampionshipProfileId) {
        return 'profilesChanged';
      }
      const { count } = await tx.leagueChampionshipYear.createMany({
        data: [{ leagueId, championshipYear, closedAt, ...league }],
        skipDuplicates: true,
      });
      if (count !== 1) return 'alreadyClosed';
      const closed = await tx.leagueChampionshipYear.findUniqueOrThrow({ where: { leagueId_championshipYear: { leagueId, championshipYear } }, select: { id: true } });
      if (record.standings.length > 0) {
        await tx.leagueChampionshipYearStanding.createMany({ data: record.standings.map((row) => ({ leagueChampionshipYearId: closed.id, ...row })) });
      }
      if (record.contests.length > 0) {
        const written = await tx.leagueChampionshipYearContest.createManyAndReturn({
          data: record.contests.map(({ finishes: _finishes, trophySlotDefinitionIds: _slots, ...contest }) => ({ leagueChampionshipYearId: closed.id, ...contest })),
          select: { id: true, contestId: true },
        });
        const rowIdOf = new Map(written.map((row) => [row.contestId, row.id]));
        const rowIdFor = (contestId: string): string => {
          const id = rowIdOf.get(contestId);
          if (id === undefined) throw new Error(`The closed year's row for contest ${contestId} was not written.`);
          return id;
        };
        const trophySlots = record.contests.flatMap((contest) => contest.trophySlotDefinitionIds.map((sportLeagueCompetitionSlotId) => ({
          leagueChampionshipYearContestId: rowIdFor(contest.contestId),
          sportLeagueCompetitionSlotId,
        })));
        if (trophySlots.length > 0) await tx.leagueChampionshipYearContestTrophySlot.createMany({ data: trophySlots });
        const finishes = record.contests.flatMap((contest) => contest.finishes.map((finish) => ({
          leagueChampionshipYearContestId: rowIdFor(contest.contestId),
          ...finish,
        })));
        if (finishes.length > 0) await tx.leagueChampionshipYearContestFinish.createMany({ data: finishes });
      }
      // The close's follow-ups (its year in review) land with it, and only with the close that made the row.
      await insertBackgroundJobs(tx, jobs);
      return 'closed';
    });
  }

  async countSavedHistoryOfSquad(squadId: string): Promise<number> {
    const [standings, finishes, cupStandings] = await Promise.all([
      this.prisma.leagueChampionshipYearStanding.count({ where: { squadId } }),
      this.prisma.leagueChampionshipYearContestFinish.count({ where: { squadId } }),
      this.prisma.cupStanding.count({ where: { squadId } }),
    ]);
    return standings + finishes + cupStandings;
  }
}
