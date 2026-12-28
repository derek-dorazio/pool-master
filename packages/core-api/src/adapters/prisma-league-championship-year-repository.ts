/**
 * Prisma adapter for the LeagueChampionshipYearRepository port (#2021): a league's closed
 * championship years and what still holds a year open.
 */

import type { Prisma } from '@prisma/client';
import type {
  ChampionshipYearState,
  LeagueChampionshipYearKey,
  LeagueChampionshipYearCloseResult,
  LeagueChampionshipYearRecord,
  LeagueChampionshipYearRepository,
  YearCloseContest,
  YearCloseSquad,
} from '@poolmaster/shared/db';
import { type BackgroundJobRequest, type ChampionshipCalendarInput, closingDayOf, type CurrentChampionshipYearInput, ContestStatus, CupStatus, NOT_OVER_SEASON_SLOT_STATUSES, seasonSlotDueAt, seasonSlotEndsBy, type UnfinishedYearSlot } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { neverOpeningDraft } from './never-opening-draft';
import { previousSeasonsOf, TROPHY_CONTEST_PARTS_SELECT, trophyContestPartsOf } from './trophy-contest-parts';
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

/** A Season with a slot still to play: whose it is, and where in its play the last of them is. */
interface SeasonEnd {
  seasonCompetitionId: string;
  /** Its sport league's, which a day-only start or end is read in. */
  timeZone: string;
  place: Pick<UnfinishedYearSlot, 'championshipYear' | 'sportLeagueId' | 'sportLeagueName' | 'phase' | 'competitionOrderIndex' | 'slotKind' | 'weekNumber'>;
}

export class PrismaLeagueChampionshipYearRepository implements LeagueChampionshipYearRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async isClosed({ leagueId, championshipYear }: LeagueChampionshipYearKey): Promise<boolean> {
    const row = await this.prisma.leagueChampionshipYear.findUnique({
      where: { leagueId_championshipYear: { leagueId, championshipYear } },
      select: { id: true },
    });
    return row !== null;
  }

  async readCalendarInput(leagueId: string, now: Date): Promise<ChampionshipCalendarInput> {
    // The closed years first (#3971): a closed year is in the calendar by its own row, so none of
    // its contests is read.
    const closedYears = await this.closedYearNumbers(leagueId);
    const counted = { leagueId, championshipYear: { notIn: closedYears }, NOT: neverOpeningDraft(now, leagueId) };
    // The years come grouped, so finished contests are never read row by row; only the year's
    // unfinished contests are, which settle away.
    const [seasons, unfinished, currentSeasonYears] = await Promise.all([
      this.prisma.contest.groupBy({ by: ['championshipYear', 'sportLeagueSeasonId'], where: counted, orderBy: [{ championshipYear: 'asc' }, { sportLeagueSeasonId: 'asc' }] }),
      this.prisma.contest.findMany({
        where: { ...counted, status: { not: ContestStatus.COMPLETED } },
        select: { id: true, name: true, status: true, championshipYear: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.currentSeasonYears(),
    ]);
    // Only the slots that can be a Season's last still to play (none for no open year): a Season
    // has dozens before them.
    const unfinishedOfOpenYears = unfinishedYearSlotsWhere(counted, { id: { in: seasons.map((row) => row.sportLeagueSeasonId) } });
    const ends = await this.seasonEnds(unfinishedOfOpenYears);
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { ...unfinishedOfOpenYears, AND: { OR: [...ends.values()].map(({ seasonCompetitionId, place: { slotKind, weekNumber } }) => ({ sportLeagueSeasonCompetitionId: seasonCompetitionId, definition: { slotKind, weekNumber } })) } },
      select: { id: true, sportLeagueSeasonId: true, startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true, isTestData: true, label: true, definition: { select: { key: true, name: true } } },
    });
    return {
      openContestYears: [...new Set(seasons.map((row) => row.championshipYear))],
      unfinishedContests: unfinished,
      closedYears,
      unfinishedSlots: slots.flatMap(({ sportLeagueSeasonId, definition, ...slot }) => {
        const end = ends.get(sportLeagueSeasonId);
        if (end === undefined) return [];
        return [{
          ...end.place,
          id: slot.id,
          key: definition.key,
          name: definition.name,
          startsAt: seasonSlotDueAt(slot, end.timeZone),
          endsAt: seasonSlotEndsBy(slot, end.timeZone),
          lastDay: closingDayOf(slot),
          isTestData: slot.isTestData,
          label: slot.label,
        }];
      }),
      currentSeasonYears,
    };
  }

  async readCurrentYearInput(leagueId: string, now: Date): Promise<CurrentChampionshipYearInput> {
    // The closed years first, as `readCalendarInput` reads them.
    const closedYears = await this.closedYearNumbers(leagueId);
    const [open, currentSeasonYears] = await Promise.all([
      this.prisma.contest.groupBy({
        by: ['championshipYear', 'status'],
        where: { leagueId, championshipYear: { notIn: closedYears }, NOT: neverOpeningDraft(now, leagueId) },
        orderBy: [{ championshipYear: 'asc' }, { status: 'asc' }],
      }),
      this.currentSeasonYears(),
    ]);
    return {
      openContestYears: [...new Set(open.map((row) => row.championshipYear))],
      liveContestYears: open.filter((row) => row.status === ContestStatus.ACTIVE).map((row) => row.championshipYear),
      closedYears,
      currentSeasonYears,
    };
  }

  /**
   * Of each Season with one of the slots, by its id: its sport league, its year, and the place its
   * last one has in play, by phase, competition, kind of slot and week. Both enums are declared in
   * play order. The slots that share the place (tournaments, a test slot beside its synced one)
   * are put in order by `compareInPlayOrder`.
   */
  private async seasonEnds(unfinished: Prisma.SportLeagueSeasonCompetitionSlotWhereInput): Promise<ReadonlyMap<string, SeasonEnd>> {
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      // Joined, so the database stops at one slot a Season: loaded apart, every slot would be read
      // and all but one dropped.
      relationLoadStrategy: 'join',
      where: { slots: { some: unfinished } },
      select: {
        id: true,
        championshipYear: true,
        sportLeague: { select: { id: true, name: true, timeZone: true } },
        slots: {
          where: unfinished,
          orderBy: [
            { seasonCompetition: { competition: { phase: { phase: 'desc' } } } },
            { seasonCompetition: { competition: { orderIndex: 'desc' } } },
            { definition: { slotKind: 'desc' } },
            { definition: { weekNumber: { sort: 'desc', nulls: 'last' } } },
          ],
          take: 1,
          select: {
            sportLeagueSeasonCompetitionId: true,
            seasonCompetition: { select: { competition: { select: { orderIndex: true, phase: { select: { phase: true } } } } } },
            definition: { select: { slotKind: true, weekNumber: true } },
          },
        },
      },
    });
    return new Map(seasons.flatMap(({ id, championshipYear, sportLeague, slots }) => slots.map((last) => [id, {
      seasonCompetitionId: last.sportLeagueSeasonCompetitionId,
      timeZone: sportLeague.timeZone,
      place: {
        championshipYear,
        sportLeagueId: sportLeague.id,
        sportLeagueName: sportLeague.name,
        phase: last.seasonCompetition.competition.phase.phase,
        competitionOrderIndex: last.seasonCompetition.competition.orderIndex,
        slotKind: last.definition.slotKind,
        weekNumber: last.definition.weekNumber,
      },
    }] as const)));
  }

  /** The league's closed years, newest first. */
  private async closedYearNumbers(leagueId: string): Promise<number[]> {
    const rows = await this.prisma.leagueChampionshipYear.findMany({ where: { leagueId }, orderBy: { championshipYear: 'desc' }, select: { championshipYear: true } });
    return rows.map((row) => row.championshipYear);
  }

  /**
   * The championship years the active sport leagues' current Seasons are in, each once: every
   * league's, not only this league's, as a league with no contests has none of its own. An active
   * league with no current Season yet adds no year.
   */
  private async currentSeasonYears(): Promise<number[]> {
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { currentOf: { isActive: true } },
      select: { championshipYear: true },
      distinct: ['championshipYear'],
      orderBy: { championshipYear: 'asc' },
    });
    return rows.map((row) => row.championshipYear);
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
    const [parts, previousSeasons] = await Promise.all([trophyContestPartsOf(this.prisma, rows), previousSeasonsOf(this.prisma, rows)]);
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
        previousSeasonId: previousSeasons.get(season.id) ?? null,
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
