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
import { type BackgroundJobRequest, type ChampionshipCalendarInput, compareCoveredSlots, ContestStatus, CupStatus, NOT_OVER_SEASON_SLOT_STATUSES, previousSeasonIds, soleItem } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { neverOpeningDraft } from './never-opening-draft';
import { SLOT_END_SELECT, slotEndsByOf } from './season-slot-select';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';
import { TEMPLATE_COVERAGE_MODE_SELECT } from './prisma-contest-repository';
import { eventNameIn, eventNamesOf } from './event-names';
import type { RepositoryClient } from '../core/repository-client';

/** A slot definition as the close copies it: what keys and names a trophy, and what puts it in play order. */
const CLOSE_DEFINITION_SELECT = { id: true, key: true, name: true, slotKind: true, weekNumber: true, awardsTrophy: true, ...SLOT_PLACE_SELECT } as const;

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
        id: true,
        name: true,
        contestType: true,
        endsAt: true,
        settledAt: true,
        configuration: { select: { template: { select: { id: true, name: true, ...TEMPLATE_COVERAGE_MODE_SELECT } } } },
        sportLeagueSeason: { select: { id: true, name: true, sportLeagueId: true, sportLeague: { select: { name: true } } } },
        seasonSlots: {
          select: {
            seasonSlot: {
              select: {
                definition: { select: CLOSE_DEFINITION_SELECT },
                eventSlot: { select: { sportEvent: { select: { id: true, name: true } } } },
              },
            },
          },
        },
        entries: { select: { squadId: true } },
        squadFinishes: { select: { squadId: true, place: true, tiedCount: true, rankedEntryCount: true }, orderBy: [{ place: 'asc' }, { squadId: 'asc' }] },
      },
    });
    // Each Season's previous one in its sport league: the next lower championship year.
    const seasons = rows.length === 0 ? [] : await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId: { in: [...new Set(rows.map((row) => row.sportLeagueSeason.sportLeagueId))] } },
      select: { id: true, sportLeagueId: true, championshipYear: true },
    });
    const previousSeason = previousSeasonIds(seasons);
    const eventsOf = (row: (typeof rows)[number]) => row.seasonSlots.flatMap(({ seasonSlot }) => (seasonSlot.eventSlot ? [seasonSlot.eventSlot.sportEvent] : []));
    const names = await eventNamesOf(this.prisma, rows.flatMap(eventsOf));
    return rows.map((row): YearCloseContest => {
      // A contest is completed by settlement, which sets the time: one without it is a broken row.
      if (row.settledAt === null) throw new Error(`Contest ${row.id} is completed but has no settled time.`);
      const definitions = [...new Map(row.seasonSlots.map(({ seasonSlot }) => [seasonSlot.definition.id, seasonSlot.definition])).values()]
        .map((definition) => ({ ...definition, ...slotPlaceOf(definition) }))
        .sort(compareCoveredSlots);
      // The contest's event, named only when it covers exactly one.
      const onlyEvent = soleItem([...new Map(eventsOf(row).map((event) => [event.id, event])).values()]);
      const season = row.sportLeagueSeason;
      return {
        id: row.id,
        name: row.name,
        contestType: row.contestType,
        template: row.configuration?.template ?? null,
        slotDefinitions: definitions.map((definition) => ({ id: definition.id, name: definition.name, awardsTrophy: definition.awardsTrophy })),
        event: onlyEvent === undefined ? null : eventNameIn(names, onlyEvent.id),
        sportLeagueId: season.sportLeagueId,
        sportLeagueName: season.sportLeague.name,
        season: { id: season.id, name: season.name },
        previousSeasonId: previousSeason.get(season.id) ?? null,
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
    // frozen points never disagree. The unique key lets one close through; a year closed already
    // keeps its first close and its record (#2666, #3971), written only with the close that made
    // the row. Each table is one multi-row insert, however many contests and squads.
    return this.prisma.$transaction(async (tx): Promise<LeagueChampionshipYearCloseResult> => {
      const league = await tx.league.findUniqueOrThrow({ where: { id: leagueId }, select: { platformPointsProfileId: true, platformChampionshipProfileId: true } });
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
