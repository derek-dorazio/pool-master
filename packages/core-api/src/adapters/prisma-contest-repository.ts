/**
 * Prisma adapter for the one ContestRepository port.
 */

import { testSlotName } from '@poolmaster/shared/display-strings';
import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  ContestCreate,
  ContestCreateResult,
  ContestHead,
  ContestRepository,
  ContestYearFull,
  ContestYearLimits,
  ContestStatusFilter,
  ContestStatusTransition,
  ContestUpdate,
  DeletedDraftContest,
  DrawOwingReceipts,
  ReminderCheck,
} from '@poolmaster/shared/db';
import { compareCoveredSlots, ContestStatus, entrySlotIdsOf, isOverSportLeagueCap, type Contest, type ContestCoveredSlot, ContestType, type SeasonSlotStatus, type SlotKind, type SportEventStatus, type SportLeagueSlotDefinition, ACTIVE_LEAGUE_CONTEST_STATUSES, UNFINISHED_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { SLOT_PLACE_SELECT, slotPlaceOf, type SlotPlaceRow } from './slot-place-select';
import { neverOpeningDraft } from './never-opening-draft';
import { forgettingReads, memoizedRead, memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import { lockContestRow, lockContestRowsAtOnce } from './contest-row-lock';
import { deleteContestConfigurations } from './contest-configuration-delete';
import { rulesConfigurationCreate } from './contest-rules-rows';
import { scoringConfigurationCreate } from './contest-scoring-rows';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { SPORT_LEAGUE_SPORT_SELECT, type SportLeagueSportRow } from './sport-of';

/**
 * The order a contest's covered slots are read in: by their event's start, then the slot's own
 * start, so a contest's events come in the order they are played. An event's own slots are put in
 * play order after the read by `inPlayOrder`, since a slot not scheduled yet has no start (#2287).
 */
export const COVERED_SLOT_ORDER: Prisma.ContestSeasonSlotOrderByWithRelationInput[] = [
  { seasonSlot: { eventSlot: { sportEvent: { startDate: 'asc' } } } },
  { seasonSlot: { startsAt: { sort: 'asc', nulls: 'last' } } },
  { sportLeagueSeasonCompetitionSlotId: 'asc' },
];

/**
 * What `inPlayOrder` reads of a covered Season slot: its definition's place in the Season's play
 * (`compareCoveredSlots`), and its event.
 */
export const COVERED_SLOT_PLAY_ORDER_SELECT = {
  definition: { select: { key: true, slotKind: true, weekNumber: true, ...SLOT_PLACE_SELECT } },
  eventSlot: { select: { sportEventId: true } },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

type PlayOrderRow = {
  seasonSlot: {
    definition: Pick<SportLeagueSlotDefinition, 'key' | 'slotKind' | 'weekNumber'> & SlotPlaceRow;
    eventSlot: { sportEventId: string } | null;
  };
};

/**
 * Covered slots read in `COVERED_SLOT_ORDER`, put in the order they are played (#2016, #2287): the
 * events in that order, and an event's own slots by their definitions' play order
 * (`compareCoveredSlots`: phase, competition, then the slot within it), which holds before the
 * sync has scheduled a slot or built its rounds. A slot no event plays stays where it was read.
 */
export function inPlayOrder<T extends PlayOrderRow>(rows: readonly T[]): T[] {
  const eventRank = new Map<string, number>();
  const keyed = rows.map((row, index) => {
    const { definition, eventSlot } = row.seasonSlot;
    if (eventSlot !== null && !eventRank.has(eventSlot.sportEventId)) eventRank.set(eventSlot.sportEventId, index);
    const group = eventSlot === null ? index : (eventRank.get(eventSlot.sportEventId) ?? index);
    return { row, index, group, place: { ...definition, ...slotPlaceOf(definition) } };
  });
  return keyed
    .sort((a, b) => a.group - b.group || compareCoveredSlots(a.place, b.place) || a.index - b.index)
    .map(({ row }) => row);
}

/** A contest that covers some slot of the event: the where that replaced "is linked to the event" (#2014). */
export function coversEventWhere(sportEventId: string | { in: string[] }): Prisma.ContestWhereInput {
  return { seasonSlots: { some: { seasonSlot: { eventSlot: { sportEventId } } } } };
}

/** What a contest read shows of each covered Season slot (#2014): its definition, competition and event. */
const COVERED_SEASON_SLOT_SELECT = {
  sportLeagueCompetitionSlotId: true,
  status: true,
  startsAt: true,
  endsAt: true,
  label: true,
  isTestData: true,
  definition: {
    select: {
      ...COVERED_SLOT_PLAY_ORDER_SELECT.definition.select,
      name: true,
      competition: { select: { ...SLOT_PLACE_SELECT.competition.select, name: true } },
    },
  },
  eventSlot: COVERED_SLOT_PLAY_ORDER_SELECT.eventSlot,
} as const;

/**
 * What every contest read joins: its Season with its sport (#2014), its covered slots in play order
 * with each slot's definition and event, its draw when it has one (#601), and a squares contest's
 * game and digits draw (#711).
 */
const CONTEST_INCLUDE = {
  sportLeagueSeason: { select: { sportLeague: { select: SPORT_LEAGUE_SPORT_SELECT } } },
  // An inactive league's contests take no entries or pick changes (#2692): read with the contest.
  league: { select: { isActive: true } },
  seasonSlots: {
    select: {
      id: true,
      sportLeagueSeasonCompetitionSlotId: true,
      seasonSlot: { select: COVERED_SEASON_SLOT_SELECT },
    },
    orderBy: COVERED_SLOT_ORDER,
  },
  draw: { select: { drawnAt: true } },
  squaresGame: { select: { sportEventRoundMatchGameId: true } },
  squaresDraw: { select: { drawnAt: true } },
} as const;

/** A status filter as a where on a contest's status: empty when it names no status. */
function statusWhere(filter: ContestStatusFilter | undefined): Pick<Prisma.ContestWhereInput, 'status'> {
  if (!filter?.statuses && !filter?.excludeStatuses?.length) return {};
  return {
    status: {
      ...(filter.statuses && { in: [...filter.statuses] }),
      ...(filter.excludeStatuses?.length && { notIn: [...filter.excludeStatuses] }),
    },
  };
}

export class PrismaContestRepository implements ContestRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findById(id: string): Promise<Contest | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contest}${id}`, async () => {
      const row = await this.prisma.contest.findFirst({
        where: { id },
        include: CONTEST_INCLUDE,
      });
      return row ? mapToContest(row) : null;
    });
  }

  async findHeadById(id: string): Promise<ContestHead | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestHead}${id}`, () => this.prisma.contest.findFirst({
      where: { id },
      select: { id: true, leagueId: true, updatedAt: true },
    }));
  }

  async findByIds(ids: readonly string[]): Promise<Contest[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.contest, ids, async (missing) => {
      const rows = await this.prisma.contest.findMany({ where: { id: { in: [...missing] } }, include: CONTEST_INCLUDE });
      return rows.map(mapToContest);
    });
  }

  async findByLeague(leagueId: string, statuses: readonly Contest['status'][]): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: { in: [...statuses] } },
      orderBy: { createdAt: 'desc' },
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findCurrentByLeague(leagueId: string, now: Date): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        leagueId,
        status: { in: [...UNFINISHED_CONTEST_STATUSES] },
        // A draft that can never open is left out (`neverOpeningDraft`).
        NOT: neverOpeningDraft(now, leagueId),
      },
      orderBy: { createdAt: 'desc' },
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findFinishedByLeague(leagueId: string, championshipYear: number): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.COMPLETED, championshipYear },
      orderBy: [{ endsAt: 'desc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findFinishedYearsByLeague(leagueId: string): Promise<number[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.COMPLETED },
      select: { championshipYear: true },
      distinct: ['championshipYear'],
      orderBy: { championshipYear: 'desc' },
    });
    return rows.map((row) => row.championshipYear);
  }

  async findOpenByLeague(leagueId: string): Promise<Array<Pick<Contest, 'id' | 'name'>>> {
    return this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.OPEN },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
  }

  async findSportLeagueIdsByYear(leagueId: string, championshipYear: number): Promise<string[]> {
    return sportLeagueIdsByYear(this.prisma, leagueId, championshipYear);
  }

  async findSportLeagueIdsOfEveryYear(leagueId: string): Promise<ReadonlyMap<number, string[]>> {
    // A contest's Season names its sport league and year (#2014): the league's Seasons with a contest.
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { contests: { some: { leagueId } } },
      select: { championshipYear: true, sportLeagueId: true },
      distinct: ['championshipYear', 'sportLeagueId'],
      orderBy: [{ championshipYear: 'asc' }, { sportLeagueId: 'asc' }],
    });
    const byYear = new Map<number, string[]>();
    for (const row of rows) {
      byYear.set(row.championshipYear, [...(byYear.get(row.championshipYear) ?? []), row.sportLeagueId]);
    }
    return byYear;
  }

  async create(contest: ContestCreate, limits: ContestYearLimits): Promise<ContestCreateResult> {
    const { configuration } = contest;
    return forgettingReads(ReadMemoKey.contestConfiguration, () => this.prisma.$transaction(async (tx) => {
      const full = await yearWithoutRoom(tx, contest.leagueId, contest.championshipYear, limits);
      if (full) return full;
      const row = await tx.contest.create({
        data: {
          leagueId: contest.leagueId,
          name: contest.name,
          status: contest.status,
          contestType: contest.contestType,
          sportLeagueSeasonId: contest.sportLeagueSeasonId,
          championshipYear: contest.championshipYear,
          platformScoringProfileId: contest.platformScoringProfileId ?? null,
          // The covered slots are written once, here (#2014): no later write adds one.
          seasonSlots: { create: contest.seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
          ...(contest.squaresGameId !== undefined && {
            squaresGame: { create: { sportEventRoundMatchGameId: contest.squaresGameId } },
          }),
          // Its configuration is written with it, all or none: a contest never exists without one.
          configuration: {
            create: {
              template: { connect: { id: configuration.templateId } },
              rulesConfiguration: { create: rulesConfigurationCreate(configuration.rules) },
              minimumEntries: configuration.minimumEntries,
              maxEntriesPerSquad: configuration.maxEntriesPerSquad,
              totalPrizePoolAmount: configuration.totalPrizePoolAmount,
              scoringConfiguration: { create: scoringConfigurationCreate(configuration.scoring, configuration.tiebreaker) },
            },
          },
        },
        include: CONTEST_INCLUDE,
      });
      return { status: 'created' as const, contest: mapToContest(row) };
    }));
  }

  async findBySportEvent(
    sportEventId: string,
    filter?: ContestStatusFilter,
  ): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        ...coversEventWhere(sportEventId),
        ...statusWhere(filter),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findSquaresOnGames(gameIds: readonly string[], filter?: ContestStatusFilter): Promise<Contest[]> {
    if (gameIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: {
        squaresGame: { sportEventRoundMatchGameId: { in: [...gameIds] } },
        ...statusWhere(filter),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findIdsCoveringSeasonSlot(seasonSlotId: string, filter?: ContestStatusFilter): Promise<string[]> {
    // The slot's Season first, so the contests' slot rows are found by their (Season, slot) index.
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
    if (slot === null) return [];
    const rows = await this.prisma.contestSeasonSlot.findMany({
      where: {
        sportLeagueSeasonId: slot.sportLeagueSeasonId,
        sportLeagueSeasonCompetitionSlotId: seasonSlotId,
        contest: statusWhere(filter),
      },
      orderBy: [{ contest: { createdAt: 'asc' } }, { contestId: 'asc' }],
      select: { contestId: true },
    });
    return rows.map((row) => row.contestId);
  }

  async findBySportEvents(sportEventIds: readonly string[]): Promise<Contest[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: coversEventWhere({ in: [...new Set(sportEventIds)] }),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findLeagueContestsOnSportEvents(leagueId: string, sportEventIds: readonly string[]): Promise<Contest[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, ...coversEventWhere({ in: [...new Set(sportEventIds)] }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findByStatuses(statuses: readonly Contest['status'][]): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: { status: { in: [...statuses] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findDraftsStartingBy(query: DraftsStartingByQuery): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: draftsStartingByWhere(query),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findLeagueDraftsStartingBy(leagueId: string, query: DraftsStartingByQuery): Promise<Contest[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, ...draftsStartingByWhere(query) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: CONTEST_INCLUDE,
    });
    return rows.map(mapToContest);
  }

  async findSweepstakesDueForDraw({ startsBy, slotStatuses, eventStatuses }: {
    startsBy: Date;
    slotStatuses: readonly SeasonSlotStatus[];
    eventStatuses: readonly SportEventStatus[];
  }): Promise<string[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        contestType: ContestType.RANDOM_DRAW,
        status: ContestStatus.OPEN,
        draw: { is: null },
        entries: { some: {} },
        // A covered slot starts by then, as `findDraftsStartingBy` reads it (#2694): a synced one by
        // its own start, a test slot by its event's.
        seasonSlots: {
          some: {
            seasonSlot: {
              OR: [
                { isTestData: false, startsAt: { lte: startsBy }, status: { in: [...slotStatuses] } },
                { isTestData: true, eventSlot: { sportEvent: { startDate: { lte: startsBy }, status: { in: [...eventStatuses] } } } },
              ],
            },
          },
        },
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async findReminderCheckIdsDue(now: Date): Promise<string[]> {
    const rows = await this.prisma.contest.findMany({
      where: { nextReminderAt: { lte: now } },
      orderBy: [{ nextReminderAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async findReminderCheckDue(contestId: string, now: Date): Promise<Contest | null> {
    const row = await this.prisma.contest.findFirst({
      where: { id: contestId, nextReminderAt: { lte: now } },
      include: CONTEST_INCLUDE,
    });
    return row === null ? null : mapToContest(row);
  }

  async scheduleReminderCheck({ contestId, at }: ReminderCheck, sweptAt: Date): Promise<void> {
    await this.prisma.contest.updateMany({
      // A check moved past the job's time was rechecked while it ran, so it is kept.
      where: { id: contestId, nextReminderAt: { lte: sweptAt } },
      data: { nextReminderAt: at },
    });
  }

  async recheckReminders(scope: { contestIds: readonly string[] } | { sportEventId: string } | { everyOpenContest: true }, at: Date): Promise<void> {
    if ('contestIds' in scope && scope.contestIds.length === 0) return;
    await this.prisma.contest.updateMany({
      where: {
        status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] },
        ...('contestIds' in scope && { id: { in: [...scope.contestIds] } }),
        ...('sportEventId' in scope && coversEventWhere(scope.sportEventId)),
        // A contest already set to look at `at` is left as it is, so a retry writes nothing (#2811).
        OR: [{ nextReminderAt: null }, { nextReminderAt: { not: at } }],
      },
      data: { nextReminderAt: at },
    });
  }

  async findDrawReceiptsPendingIds(): Promise<string[]> {
    const rows = await this.prisma.contestDraw.findMany({
      where: { receiptsPendingContestSeasonSlotId: { not: null } },
      orderBy: [{ drawnAt: 'asc' }, { contestId: 'asc' }],
      select: { contestId: true },
    });
    return rows.map((row) => row.contestId);
  }

  async findDrawReceiptsPendingOf(contestId: string): Promise<DrawOwingReceipts | null> {
    const row = await this.prisma.contestDraw.findFirst({
      where: { contestId, receiptsPendingContestSeasonSlotId: { not: null } },
      select: {
        contestId: true,
        receiptsFailedAttempts: true,
        receiptsPendingContestSeasonSlot: { select: { seasonSlot: { select: { eventSlot: { select: { sportEventId: true } } } } } },
      },
    });
    // The dealt slot's event: a covered slot keeps its event, so only a slot since re-homed has none.
    return row === null ? null : {
      contestId: row.contestId,
      sportEventId: row.receiptsPendingContestSeasonSlot?.seasonSlot.eventSlot?.sportEventId ?? null,
      failedAttempts: row.receiptsFailedAttempts,
    };
  }

  async clearDrawReceiptsPending(contestIds: readonly string[]): Promise<void> {
    if (contestIds.length === 0) return;
    await this.prisma.contestDraw.updateMany({
      where: { contestId: { in: [...contestIds] }, receiptsPendingContestSeasonSlotId: { not: null } },
      data: { receiptsPendingContestSeasonSlotId: null },
    });
  }

  async recordDrawReceiptsFailed(contestIds: readonly string[]): Promise<void> {
    if (contestIds.length === 0) return;
    await this.prisma.contestDraw.updateMany({
      where: { contestId: { in: [...contestIds] }, receiptsPendingContestSeasonSlotId: { not: null } },
      data: { receiptsFailedAttempts: { increment: 1 } },
    });
  }

  async transitionStatus(id: string, transition: ContestStatusTransition): Promise<boolean> {
    return (await this.transitionStatuses([id], transition)).length > 0;
  }

  /**
   * One guarded write. With `jobs`, the jobs for the contests it moved are written in the same
   * transaction, so a move that rolls back queues nothing and a committed one never loses its job.
   */
  async transitionStatuses(ids: readonly string[], transition: ContestStatusTransition): Promise<string[]> {
    if (ids.length === 0) return [];
    const { jobs } = transition;
    const move = async (db: PrismaClient | Prisma.TransactionClient): Promise<string[]> => {
      const moved = (await db.contest.updateManyAndReturn({
        where: { id: { in: [...ids] }, status: { in: [...transition.from] } },
        data: toStatusTransitionData(transition),
        select: { id: true },
      })).map((row) => row.id);
      if (jobs && moved.length > 0) await insertBackgroundJobs(db, jobs(moved));
      return moved;
    };
    return forgettingReads(ReadMemoKey.contest, () => (jobs ? this.prisma.$transaction(move) : move(this.prisma)));
  }

  async replaceCoveredSlots(id: string, seasonSlotIds: readonly string[], whileIn: readonly Contest['status'][]): Promise<boolean> {
    // The contest row lock comes first, as every entry write and the draw take it (#644), so an
    // entry created meanwhile is either seen here or created after with the new events, and the
    // status read under it is the one the change is made in.
    return forgettingReads(ReadMemoKey.contest, () => this.prisma.$transaction(async (tx) => {
      await lockContestRow(tx, id);
      const contest = await tx.contest.findUniqueOrThrow({ where: { id }, select: { sportLeagueSeasonId: true, status: true, contestType: true } });
      if (!whileIn.includes(contest.status)) return false;
      const current = await tx.contestSeasonSlot.findMany({
        where: { contestId: id },
        select: { sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { eventSlot: { select: { sportEventId: true } } } } },
      });
      const next = seasonSlotIds.length === 0 ? [] : await tx.sportEventSlot.findMany({
        where: { sportLeagueSeasonId: contest.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] } },
        select: { sportEventId: true },
      });
      const sportEventIds = [...new Set(next.map((slot) => slot.sportEventId))];
      const removed = [...new Set(current.flatMap((row) => (row.seasonSlot.eventSlot ? [row.seasonSlot.eventSlot.sportEventId] : [])))]
        .filter((eventId) => !sportEventIds.includes(eventId));
      if (removed.length > 0) {
        await tx.contestEntryPick.deleteMany({
          where: { entry: { contestId: id }, sportEventParticipant: { sportEventId: { in: removed } } },
        });
        await tx.contestEntryRoundMatchPrediction.deleteMany({
          where: { contestEntry: { contestId: id }, sportEventRoundMatch: { sportEventId: { in: removed } } },
        });
      }
      // Only the slots that change are removed or added (#2014), so an entry keeps its rows for
      // the slots it still covers (#2016); a removed slot's entry rows go with it.
      const kept = new Set(seasonSlotIds);
      await tx.contestSeasonSlot.deleteMany({
        where: { contestId: id, sportLeagueSeasonCompetitionSlotId: { notIn: [...kept] } },
      });
      const had = new Set(current.map((row) => row.sportLeagueSeasonCompetitionSlotId));
      await tx.contestSeasonSlot.createMany({
        data: seasonSlotIds.filter((slotId) => !had.has(slotId)).map((sportLeagueSeasonCompetitionSlotId) => ({
          contestId: id,
          sportLeagueSeasonId: contest.sportLeagueSeasonId,
          sportLeagueSeasonCompetitionSlotId,
        })),
      });
      // Each entry gets a DRAFT row for every slot it should have one for now, and loses the
      // rows it should not: with one row per entry, that row follows the first covered slot.
      const covered = inPlayOrder(await tx.contestSeasonSlot.findMany({
        where: { contestId: id },
        select: { id: true, seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } },
        orderBy: COVERED_SLOT_ORDER,
      }));
      const rowSlotIds = entrySlotIdsOf({ contestType: contest.contestType, coveredSlots: covered.map((slot) => ({ contestSeasonSlotId: slot.id })) });
      await tx.contestEntrySlot.deleteMany({ where: { contestId: id, contestSeasonSlotId: { notIn: rowSlotIds } } });
      const entries = await tx.contestEntry.findMany({ where: { contestId: id }, select: { id: true } });
      const rows = entries.flatMap((entry) => rowSlotIds.map((contestSeasonSlotId) => ({ contestEntryId: entry.id, contestId: id, contestSeasonSlotId })));
      // A contest still in Set up has no entries, so nothing to write.
      if (rows.length > 0) await tx.contestEntrySlot.createMany({ data: rows, skipDuplicates: true });
      return true;
    }));
  }

  async update(id: string, updates: ContestUpdate): Promise<Contest> {
    const row = await forgettingReads(ReadMemoKey.contest, () => this.prisma.contest.update({
      where: { id },
      data: {
        ...(updates.name !== undefined && { name: updates.name }),
        ...(updates.endsAt !== undefined && { endsAt: updates.endsAt }),
      },
      include: CONTEST_INCLUDE,
    }));
    return mapToContest(row);
  }

  async delete(id: string): Promise<void> {
    // Delete child records in dependency order before removing the contest
    // The configuration's scoring rules and prize definitions reference it without a cascade,
    // so they go first. Before #247 they were not deleted at all: harmless while no DRAFT contest
    // had a rule, a foreign-key failure once #246 gave every golf configuration one. Entry
    // standings cascade from the contest.
    // The contest row lock comes first, the order a random draw takes it in (#646).
    await forgettingReads([ReadMemoKey.contestConfiguration, ReadMemoKey.contest], () => this.prisma.$transaction(async (tx) => {
      await lockContestRow(tx, id);
      await tx.contestEntryPick.deleteMany({ where: { entry: { contestId: id } } });
      await tx.contestEntry.deleteMany({ where: { contestId: id } });
      await deleteContestConfigurations(tx, { contestId: id });
      await tx.contest.delete({ where: { id } });
    }));
  }

  async deleteAbandonedDraftsBatch(lastSlotStartedBefore: Date, limit: number): Promise<DeletedDraftContest[]> {
    const where = abandonedDraftWhere(lastSlotStartedBefore);
    const candidates = await this.prisma.contest.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: limit });
    if (candidates.length === 0) return [];
    return this.prisma.$transaction(async (tx) => {
      // The candidates were chosen before the locks. A commissioner may have opened one or given
      // it a later slot meanwhile, so the batch is read again under them.
      await lockContestRowsAtOnce(tx, candidates.map((contest) => contest.id));
      const drafts = await tx.contest.findMany({
        where: { id: { in: candidates.map((contest) => contest.id) }, ...where },
        select: { id: true, leagueId: true },
        orderBy: { id: 'asc' },
      });
      if (drafts.length === 0) return drafts;
      // The same child-first order `delete` takes, for every draft of the batch at once.
      const contestId = { in: drafts.map((draft) => draft.id) };
      await tx.contestEntryPick.deleteMany({ where: { entry: { contestId } } });
      await tx.contestEntry.deleteMany({ where: { contestId } });
      await deleteContestConfigurations(tx, { contestId });
      await tx.contest.deleteMany({ where: { id: contestId } });
      return drafts;
    });
  }
}

type DraftsStartingByQuery = Parameters<ContestRepository['findDraftsStartingBy']>[0];

/**
 * The drafts created by `createdBy` covering a slot that starts by `startsBy` (#2694): a synced
 * slot by its own start, never its event's, so a draft on a later slot of an event under way is
 * read; a test slot, which the sync never schedules, by its event's. The sweep works out the
 * draft's own close.
 */
function draftsStartingByWhere({ startsAfter, startsBy, createdBy, slotStatuses, eventStatuses }: DraftsStartingByQuery): Prisma.ContestWhereInput {
  return {
    status: ContestStatus.DRAFT,
    createdAt: { lte: createdBy },
    seasonSlots: {
      some: {
        seasonSlot: {
          OR: [
            { isTestData: false, startsAt: { gt: startsAfter, lte: startsBy }, status: { in: [...slotStatuses] } },
            { isTestData: true, eventSlot: { sportEvent: { startDate: { lte: startsBy }, status: { in: [...eventStatuses] } } } },
          ],
        },
      },
    },
  };
}

/**
 * A DRAFT contest covering at least one Season slot, every one of which started before the cutoff
 * (#1195, #2976). A draft closes by its own covered slots, never its event's start: on a
 * season-long event whose first slot is long past, a draft on a slot still to come is kept. A
 * synced slot goes by its own start, whatever its status, since one in play, decided or called off
 * that long ago can never open a contest; one the sync has given no start yet has no date to age
 * by and is kept. A test slot, which the sync never schedules, goes by its event's start, as the
 * one slot rule (`hasSeasonSlotStarted`) reads it.
 */
function abandonedDraftWhere(lastSlotStartedBefore: Date): Prisma.ContestWhereInput {
  return {
    status: ContestStatus.DRAFT,
    seasonSlots: {
      some: {},
      every: {
        seasonSlot: {
          OR: [
            // Not null said out loud: `every` is a NOT EXISTS of the slots failing this, and SQL
            // reads `NULL < cutoff` as unknown, so a slot with no start would not fail it.
            { isTestData: false, startsAt: { not: null, lt: lastSlotStartedBefore } },
            { isTestData: true, eventSlot: { sportEvent: { startDate: { lt: lastSlotStartedBefore } } } },
          ],
        },
      },
    },
  };
}

type CoveredSeasonSlotRow = {
  sportLeagueCompetitionSlotId: string;
  status: SeasonSlotStatus;
  startsAt: Date | null;
  endsAt: Date | null;
  label: string | null;
  isTestData: boolean;
  definition: { key: string; name: string | null; slotKind: SlotKind; weekNumber: number | null; competition: SlotPlaceRow['competition'] & { name: string | null } };
  eventSlot: { sportEventId: string } | null;
};

function toCoveredSlot(contestSeasonSlotId: string, seasonSlotId: string, slot: CoveredSeasonSlotRow): ContestCoveredSlot {
  return {
    contestSeasonSlotId,
    seasonSlotId,
    slotDefinitionId: slot.sportLeagueCompetitionSlotId,
    key: slot.definition.key,
    // A test slot is told apart from its definition's other test slots by its label, beside the
    // round or week it plays (#2696).
    name: slot.label === null ? slot.definition.name : testSlotName({ ...slot.definition, label: slot.label }),
    slotKind: slot.definition.slotKind,
    weekNumber: slot.definition.weekNumber,
    status: slot.status,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
    isTestData: slot.isTestData,
    sportEventId: slot.eventSlot?.sportEventId ?? null,
    competitionCode: slot.definition.competition.code,
    competitionName: slot.definition.competition.name,
  };
}

function mapToContest(row: {
  id: string;
  leagueId: string;
  league: { isActive: boolean };
  sportLeagueSeasonId: string;
  championshipYear: number;
  sportLeagueSeason: { sportLeague: SportLeagueSportRow };
  seasonSlots: { id: string; sportLeagueSeasonCompetitionSlotId: string; seasonSlot: CoveredSeasonSlotRow }[];
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  draw?: { drawnAt: Date } | null;
  squaresGame?: { sportEventRoundMatchGameId: string } | null;
  squaresDraw?: { drawnAt: Date } | null;
  openedAt: Date | null;
  endsAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): Contest {
  const { sport } = row.sportLeagueSeason.sportLeague;
  const seasonSlots = inPlayOrder(row.seasonSlots);
  return {
    id: row.id,
    leagueId: row.leagueId,
    leagueIsActive: row.league.isActive,
    // The covered slots' events, each once, in the order the slots are played.
    sportEventIds: [...new Set(seasonSlots.flatMap(({ seasonSlot }) => (seasonSlot.eventSlot ? [seasonSlot.eventSlot.sportEventId] : [])))],
    coveredSlotDefinitionIds: seasonSlots.map(({ seasonSlot }) => seasonSlot.sportLeagueCompetitionSlotId),
    coveredSeasonSlotIds: seasonSlots.map((covered) => covered.sportLeagueSeasonCompetitionSlotId),
    coveredSlots: seasonSlots.map(({ id, sportLeagueSeasonCompetitionSlotId, seasonSlot }) => toCoveredSlot(id, sportLeagueSeasonCompetitionSlotId, seasonSlot)),
    name: row.name,
    status: row.status,
    contestType: row.contestType,
    sport: sport.sport,
    sportUrlSegment: sport.urlSegment,
    openedAt: row.openedAt ?? undefined,
    endsAt: row.endsAt ?? undefined,
    // A contest has at most one of the two draws: a random draw's deal or squares' digits.
    drawnAt: row.draw?.drawnAt ?? row.squaresDraw?.drawnAt ?? undefined,
    squaresGame: row.squaresGame ? { sportEventRoundMatchGameId: row.squaresGame.sportEventRoundMatchGameId } : undefined,
    sportLeagueSeasonId: row.sportLeagueSeasonId,
    championshipYear: row.championshipYear,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The different sports leagues of the league's contests in one season (#947), drafts included. */
async function sportLeagueIdsByYear(
  db: PrismaClient | Prisma.TransactionClient,
  leagueId: string,
  championshipYear: number,
): Promise<string[]> {
  // A contest's Season names its sport league (#2014): the league's Seasons of that year with a contest.
  const rows = await db.sportLeagueSeason.findMany({
    where: { championshipYear, contests: { some: { leagueId } } },
    select: { sportLeagueId: true },
    distinct: ['sportLeagueId'],
  });
  return rows.map((row) => row.sportLeagueId);
}

/**
 * Null when the championship year has room for a contest in `limits.sportLeagueId`, else the cap and how
 * many sports leagues it already uses. Takes the league's row lock first, so contests made or moved into the
 * year meanwhile are counted, and two racing for its last sports league cannot both get it.
 */
async function yearWithoutRoom(
  tx: Prisma.TransactionClient,
  leagueId: string,
  championshipYear: number,
  limits: ContestYearLimits,
): Promise<ContestYearFull | null> {
  if (limits.sportLeaguesPerYear === null) return null;
  // poolmaster-allow-raw-sql: a row lock (SELECT … FOR UPDATE): Prisma has no row locks
  await tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`;
  const used = await sportLeagueIdsByYear(tx, leagueId, championshipYear);
  return isOverSportLeagueCap(used, limits.sportLeaguesPerYear, limits.sportLeagueId)
    ? { status: 'sportsLeagueLimitReached', sportLeaguesPerYear: limits.sportLeaguesPerYear, sportLeagueCount: used.length }
    : null;
}

/** The columns a status move writes: the status, and each moment it sets. */
function toStatusTransitionData(transition: ContestStatusTransition): Prisma.ContestUpdateManyMutationInput {
  return {
    status: transition.to,
    ...(transition.openedAt && { openedAt: transition.openedAt }),
    ...(transition.nextReminderAt && { nextReminderAt: transition.nextReminderAt }),
    ...(transition.endsAt && { endsAt: transition.endsAt }),
    ...(transition.settledAt && { settledAt: transition.settledAt }),
  };
}
