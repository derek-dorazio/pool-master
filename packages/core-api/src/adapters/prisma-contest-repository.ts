/**
 * Prisma adapter for the one ContestRepository port.
 */

import { testSlotName } from '@poolmaster/shared/display-strings';
import type { Prisma } from '@prisma/client';
import type {
  BackgroundJobRepository,
  ContestLeaderboardInputVersions,
  ContestAlreadyRunning,
  ContestSameFormatRunning,
  ContestCreate,
  ContestCreateResult,
  CoveredSlotsReplaceResult,
  ContestRepository,
  ContestYearFull,
  ContestYearLimits,
  ContestStatusMoveWrite,
  DeletedDraftContest,
  ReminderCheck,
  RunningContestNamed,
  SeasonSlotDue,
  SquaresContestOnGame,
  ListedSeasonSlot,
  SportLeagueSeasonRepository,
  UnfinishedRankedContest,
  ContestTypeDefinitionReader,
} from '@poolmaster/shared/db';
import { contestsRunningOnSlots, markSlotsAfterEnd, slotPeriodsOf, unconfirmedOtherPresets, type ContestLikeTarget, type ContestsRunningOnSlots, type ContestRow, type ListedContest, type ContestWithCoverage, type ContestWithDraw, type ContestWithSport, type ContestStatusSource, type OpenContestWindow, type RunningContestShape, coveredSlotsInPlayOrder, CONTEST_INITIAL_STATUS, ContestStatus, entrySlotIdsOf, isOverSportLeagueCap, type Contest, type ContestCoveredSlot, type ContestType, ACTIVE_LEAGUE_CONTEST_STATUSES, UNFINISHED_CONTEST_STATUSES, type ContestReach, type SlotFinishReach } from '@poolmaster/shared/domain';
import { inPlayOrder, type PlayOrderRow } from './covered-slot-order';
import { neverOpeningDraft } from './never-opening-draft';
import { slotLockedWhere, slotLockingWithinWhere } from './prisma-lock';
import { SEASON_SLOT_NOT_OVER_WHERE, seasonSlotStartedBeforeWhere } from './prisma-season-slot-started';
import { forgettingReads, memoizedRead, memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import { deleteContestConfigurations } from './contest-configuration-delete';
import type { ContestConfigurationRows } from './configuration-rows';
import { SEASON_WITH_SPORT_SELECT, SPORT_LEAGUE_OF_SEASON_SELECT } from './sport-of';
import { COVERED_SEASON_SLOT_SELECT, COVERED_SLOT_PLAY_ORDER_SELECT, SLOT_EVENT_SELECT } from './season-slot-select';
import { LEAGUE_STATUS_SELECT } from './league-status-select';
import { EVENT_VERSIONS_SELECT, LATEST_SQUAD_VERSION, SPORT_LEAGUE_VERSION_SELECT } from './version-select';
import { createEntrySlots, ENTERED_ENTRY_WHERE } from './contest-entry-slot-status';
import type { WithoutStatus } from './without-status';
import type { ContestClient, ContestTransactionClient } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

/**
 * How a contest covers its Season's slots, read from its template (#2971): the one select every
 * read of a contest's coverage mode joins, so there is one place it is read from.
 */
export const TEMPLATE_COVERAGE_MODE_SELECT = { coverageMode: true } as const satisfies Prisma.ContestConfigTemplateSelect;

/** A contest that covers some slot of the event: the where that replaced "is linked to the event" (#2014). */
export function coversEventWhere(sportEventId: string | { in: string[] }): Prisma.ContestWhereInput {
  return { seasonSlots: { some: { seasonSlot: { eventSlot: { sportEventId } } } } };
}

/**
 * An open or live contest whose next reminder check is not `at` already: one set to it is left as it
 * is, so a retry writes nothing (#2811).
 */
function openToRecheckWhere(at: Date) {
  return {
    status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] },
    OR: [{ nextReminderAt: null }, { nextReminderAt: { not: at } }],
  } satisfies Prisma.ContestWhereInput;
}

/** The contest's own columns, joining nothing (`ContestRow`). Each deeper read adds its joins to it. */
const CONTEST_ROW_SELECT = {
  id: true,
  leagueId: true,
  name: true,
  status: true,
  contestType: true,
  openedAt: true,
  endsAt: true,
  sportLeagueSeasonId: true,
  championshipYear: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.ContestSelect;

/** The contest with its covered slots, each with its definition and event (`ContestWithCoverage`). */
const CONTEST_WITH_COVERAGE_SELECT = {
  ...CONTEST_ROW_SELECT,
  endedEarlyOnContestSeasonSlotId: true,
  seasonSlots: {
    select: {
      id: true,
      sportLeagueSeasonCompetitionSlotId: true,
      countedGameCount: true,
      seasonSlot: { select: COVERED_SEASON_SLOT_SELECT },
    },
  },
} as const satisfies Prisma.ContestSelect;

/**
 * The contest with its coverage, its league's status, its draw when it has one (#601), and a
 * squares contest's Game and digits draw (#711) (`ContestWithDraw`).
 */
const CONTEST_WITH_DRAW_SELECT = {
  ...CONTEST_WITH_COVERAGE_SELECT,
  // An inactive league's contests take no entries or pick changes (#2692): read with the contest.
  league: { select: LEAGUE_STATUS_SELECT },
  draw: { select: { drawnAt: true } },
  squaresGame: { select: { sportEventRoundMatchGameId: true } },
  squaresDraw: { select: { drawnAt: true } },
} as const satisfies Prisma.ContestSelect;

/** What decides whether an open contest takes entries now, and its name (`OpenContestWindow`). */
const OPEN_CONTEST_WINDOW_SELECT = {
  id: true,
  name: true,
  status: true,
  contestType: true,
  league: CONTEST_WITH_DRAW_SELECT.league,
  draw: CONTEST_WITH_DRAW_SELECT.draw,
  squaresGame: CONTEST_WITH_DRAW_SELECT.squaresGame,
  squaresDraw: CONTEST_WITH_DRAW_SELECT.squaresDraw,
  seasonSlots: {
    select: {
      seasonSlot: {
        select: {
          id: true,
          status: true,
          locksAt: true,
          ...SLOT_EVENT_SELECT,
        },
      },
    },
  },
} as const satisfies Prisma.ContestSelect;

/** The contest with its draw, and its Season's sport (#2014) (`ContestWithSport`). */
const CONTEST_WITH_SPORT_SELECT = {
  ...CONTEST_WITH_DRAW_SELECT,
  sportLeagueSeason: { select: SEASON_WITH_SPORT_SELECT },
  configuration: { select: { template: { select: TEMPLATE_COVERAGE_MODE_SELECT } } },
} as const satisfies Prisma.ContestSelect;

/** A listed contest without its slots, which `findCurrentByLeague` reads apart (`ListedContest`). */
const LISTED_CONTEST_SELECT = {
  id: true,
  leagueId: true,
  name: true,
  status: true,
  contestType: true,
  championshipYear: true,
  league: CONTEST_WITH_DRAW_SELECT.league,
  draw: CONTEST_WITH_DRAW_SELECT.draw,
  squaresGame: CONTEST_WITH_DRAW_SELECT.squaresGame,
  squaresDraw: CONTEST_WITH_DRAW_SELECT.squaresDraw,
  sportLeagueSeason: CONTEST_WITH_SPORT_SELECT.sportLeagueSeason,
  configuration: CONTEST_WITH_SPORT_SELECT.configuration,
} as const satisfies Prisma.ContestSelect;

/**
 * What the contest status check reads (#4095, `ContestStatusSource`): the contest's type,
 * its draw, its squares Game's id, and each covered slot's status and times with what puts the
 * slots in play order. Read in no order: `inPlayOrder` orders them, and ordering in SQL would join
 * their events.
 */
const CONTEST_STATUS_SOURCE_SELECT = {
  contestType: true,
  draw: CONTEST_WITH_DRAW_SELECT.draw,
  squaresDraw: CONTEST_WITH_DRAW_SELECT.squaresDraw,
  squaresGame: CONTEST_WITH_DRAW_SELECT.squaresGame,
  seasonSlots: { select: { seasonSlot: { select: { ...COVERED_SLOT_PLAY_ORDER_SELECT, status: true, locksAt: true } } } },
} as const satisfies Prisma.ContestSelect;

/** What the one-contest-per-format rule reads of a running contest (#3468, `RunningContestShape`). */
const RUNNING_SHAPE_SELECT = {
  id: true,
  contestType: true,
  configuration: { select: { templateId: true } },
  seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } },
  squaresGame: { select: { sportEventRoundMatchGameId: true } },
} as const satisfies Prisma.ContestSelect;

/** A contest row read with `RUNNING_SHAPE_SELECT`, as the domain's running shape. */
function toRunningShape(row: Prisma.ContestGetPayload<{ select: typeof RUNNING_SHAPE_SELECT }>): RunningContestShape {
  // A contest is written with its configuration, all or none (create): one without is a broken row.
  if (row.configuration === null) throw new Error(`Contest ${row.id} has no configuration.`);
  return {
    id: row.id,
    contestType: row.contestType,
    templateId: row.configuration.templateId,
    coveredSeasonSlotIds: row.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId),
    squaresGame: row.squaresGame ? { sportEventRoundMatchGameId: row.squaresGame.sportEventRoundMatchGameId } : undefined,
  };
}

/** The same with its name, which a refusal names it by (`RunningContestNamed`). */
function toNamedRunningShape(row: Parameters<typeof toRunningShape>[0] & { name: string }): RunningContestShape & RunningContestNamed {
  return { ...toRunningShape(row), name: row.name };
}

/**
 * The contests in any of these statuses that a Season slot runs (18.A): those covering it, but a
 * contest played on one Game (squares), which goes live and settles with that Game. The one
 * filter the slot's settle job lists them by and a root admin's consequence counts them by
 * (#3300), so what the admin is told is what the job then reaches.
 */
function contestsRunBySeasonSlotWhere(seasonSlotId: string, statuses: readonly ContestStatus[]): Prisma.ContestWhereInput {
  return {
    status: { in: [...statuses] },
    squaresGame: { is: null },
    // Through the slot's own row, not the id column: a contest's slots are indexed by Season first.
    seasonSlots: { some: { seasonSlot: { id: seasonSlotId } } },
  };
}

/**
 * The contests past DRAFT whose own row for the Season slot meets `slotRow` (#4553): the one shape
 * the due read and its count filter by, so the read starts from the slot's rows.
 */
function contestsWithSlotRowWhere(seasonSlotId: string, slotRow: Prisma.ContestSeasonSlotWhereInput): Prisma.ContestWhereInput {
  return {
    status: { not: ContestStatus.DRAFT },
    // Through the slot's own row, not the id column: a contest's slots are indexed by Season first.
    seasonSlots: { some: { seasonSlot: { id: seasonSlotId }, ...slotRow } },
  };
}

/** A contest's row for a slot it took in at a revision below the slot's own (`isResultsRevisionDue`, with a saved revision). */
function takenInBelow(resultsRevision: number): Prisma.ContestSeasonSlotWhereInput {
  return { settledResultsRevision: { lt: resultsRevision } };
}

/**
 * A contest's row for a slot it never took in, but a contest played on one Game (squares), whose
 * first settle is its Game's, and a contest that ended early (#4625): it took in every slot it
 * played as it ended, so a slot it never took in comes after its end and is none of its weeks.
 */
const NEVER_TAKEN_IN = { settledResultsRevision: null, contest: { squaresGame: { is: null }, endedEarlyOnContestSeasonSlotId: null } } satisfies Prisma.ContestSeasonSlotWhereInput;

/** A pick'em that counts only ranked games: its rules name a top N (#2165). */
const RANKED_PICK_EM = { configuration: { is: { rulesConfiguration: { pickEm: { is: { rankedTopN: { not: null } } } } } } } satisfies Prisma.ContestWhereInput;

/** What the contests' adapter is handed besides its client. */
export interface ContestRepositoryDeps {
  /** The writer of contests' own rules and scoring rows (#4044). */
  readonly configurationRows: ContestConfigurationRows;
  readonly locks: Pick<RowLocks, 'league' | 'contest' | 'contestsAtOnce'>;
  /** The job queue owner's write of the jobs that follow a status move, in the move's transaction. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** The sport catalog owner's read of the slots a league's listed contests cover. */
  readonly seasons: Pick<SportLeagueSeasonRepository, 'findListedSlots'>;
  /** What each contest type is, attached to every contest read as its `typeDefinition` (#4419). */
  readonly typeDefinitions: ContestTypeDefinitionReader;
}

export class PrismaContestRepository implements ContestRepository {
  private readonly configurationRows: ContestRepositoryDeps['configurationRows'];
  private readonly locks: ContestRepositoryDeps['locks'];
  private readonly jobQueue: ContestRepositoryDeps['jobQueue'];
  private readonly seasons: ContestRepositoryDeps['seasons'];
  private readonly typeDefinitions: ContestRepositoryDeps['typeDefinitions'];

  constructor(private readonly prisma: ContestClient, deps: ContestRepositoryDeps) {
    this.locks = deps.locks;
    this.configurationRows = deps.configurationRows;
    this.jobQueue = deps.jobQueue;
    this.seasons = deps.seasons;
    this.typeDefinitions = deps.typeDefinitions;
  }

  async findLeaderboardInputVersions(contestIds: readonly string[]): Promise<ContestLeaderboardInputVersions[]> {
    if (contestIds.length === 0) return [];
    // One statement: joined, not one read per relation, so the key costs the same for every board.
    const rows = await this.prisma.contest.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...contestIds] } },
      select: {
        id: true,
        updatedAt: true,
        _count: { select: { entries: true } },
        sportLeagueSeason: { select: { sportLeague: { select: SPORT_LEAGUE_VERSION_SELECT } } },
        league: { select: { squads: { where: { entries: { some: { contestId: { in: [...contestIds] } } } }, ...LATEST_SQUAD_VERSION } } },
        entries: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
        entryStandings: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
        seasonSlots: {
          select: {
            entrySlots: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
            entrySlotStandings: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
            seasonSlot: { select: { eventSlot: { select: { sportEvent: { select: EVENT_VERSIONS_SELECT } } } } },
          },
        },
      },
    });
    const latest = (times: readonly Date[]): Date | null => times.reduce<Date | null>((max, at) => (max === null || at > max ? at : max), null);
    return rows.map((row) => ({
      contestId: row.id,
      contestUpdatedAt: row.updatedAt,
      entryCount: row._count.entries,
      latestEntryUpdatedAt: row.entries[0]?.updatedAt ?? null,
      latestEntrySlotUpdatedAt: latest(row.seasonSlots.flatMap(({ entrySlots }) => entrySlots.map(({ updatedAt }) => updatedAt))),
      latestTeamUpdatedAt: row.league.squads[0]?.updatedAt ?? null,
      sportLeagueUpdatedAt: row.sportLeagueSeason.sportLeague.updatedAt,
      latestStandingUpdatedAt: latest([
        ...row.entryStandings.map(({ updatedAt }) => updatedAt),
        ...row.seasonSlots.flatMap(({ entrySlotStandings }) => entrySlotStandings.map(({ updatedAt }) => updatedAt)),
      ]),
      events: [...new Map(row.seasonSlots.flatMap(({ seasonSlot }) => {
        const event = seasonSlot.eventSlot?.sportEvent;
        if (event === undefined) return [];
        return [[event.id, { sportEventId: event.id, resultsVersion: event.resultsVersion, scheduleVersion: event.scheduleVersion, fieldVersion: event.fieldVersion }] as const];
      })).values()],
    }));
  }

  async findRowById(id: string): Promise<ContestRow | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestRow}${id}`, async () => {
      const row = await this.prisma.contest.findUnique({ where: { id }, select: CONTEST_ROW_SELECT });
      return row === null ? null : toContestRow(row, this.typeDefinitions);
    });
  }

  async findWithCoverageById(id: string): Promise<ContestWithCoverage | null> {
    const row = await this.prisma.contest.findUnique({ where: { id }, select: CONTEST_WITH_COVERAGE_SELECT });
    return row === null ? null : toContestWithCoverage(row, this.typeDefinitions);
  }

  async findWithDrawById(id: string): Promise<ContestWithDraw | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.contestWithDraw}${id}`, async () => {
      const row = await this.prisma.contest.findUnique({ relationLoadStrategy: 'join', where: { id }, select: CONTEST_WITH_DRAW_SELECT });
      return row === null ? null : toContestWithDraw(row, this.typeDefinitions);
    });
  }

  async findWithSportById(id: string): Promise<ContestWithSport | null> {
    const row = await this.prisma.contest.findUnique({ relationLoadStrategy: 'join', where: { id }, select: CONTEST_WITH_SPORT_SELECT });
    return row === null ? null : toContestWithSport(row, this.typeDefinitions);
  }

  async findStatusSourceById(id: string): Promise<ContestStatusSource | null> {
    const row = await this.prisma.contest.findUnique({ relationLoadStrategy: 'join', where: { id }, select: CONTEST_STATUS_SOURCE_SELECT });
    return row === null ? null : toContestStatusSource(row, this.typeDefinitions);
  }

  async findRowsByIds(ids: readonly string[]): Promise<ContestRow[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.contestRow, ids, async (missing) => {
      const rows = await this.prisma.contest.findMany({ where: { id: { in: [...missing] } }, select: CONTEST_ROW_SELECT });
      return rows.map((row) => toContestRow(row, this.typeDefinitions));
    });
  }

  async findWithDrawByIds(ids: readonly string[]): Promise<ContestWithDraw[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.contestWithDraw, ids, async (missing) => {
      const rows = await this.prisma.contest.findMany({ where: { id: { in: [...missing] } }, select: CONTEST_WITH_DRAW_SELECT });
      return rows.map((row) => toContestWithDraw(row, this.typeDefinitions));
    });
  }

  async findOpenWindowsByLeague(leagueId: string): Promise<OpenContestWindow[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, status: ContestStatus.OPEN },
      orderBy: { createdAt: 'desc' },
      select: OPEN_CONTEST_WINDOW_SELECT,
    });
    return rows.map((row) => toOpenContestWindow(row, this.typeDefinitions));
  }

  async findCurrentEnteredBySquad(squadId: string): Promise<ContestWithDraw[]> {
    const rows = await this.prisma.contest.findMany({
      where: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] }, entries: { some: { squadId } } },
      orderBy: { createdAt: 'desc' },
      select: CONTEST_WITH_DRAW_SELECT,
    });
    return rows.map((row) => toContestWithDraw(row, this.typeDefinitions));
  }

  async findSquadsHoldingEntries({ id: contestId, typeDefinition }: Pick<ContestRow, 'id' | 'typeDefinition'>): Promise<ReadonlyMap<string, { hasEntered: boolean }>> {
    const squadsWith = (where: Prisma.ContestEntryWhereInput) => this.prisma.contestEntry.groupBy({ by: ['squadId'], where: { contestId, ...where } });
    const [holding, entered] = await Promise.all([squadsWith({}), squadsWith(ENTERED_ENTRY_WHERE[typeDefinition.enteredBy])]);
    const enteredSquadIds = new Set(entered.map(({ squadId }) => squadId));
    return new Map(holding.map(({ squadId }) => [squadId, { hasEntered: enteredSquadIds.has(squadId) }]));
  }

  async countActiveByLeagues(leagueIds: readonly string[]): Promise<Map<string, number>> {
    if (leagueIds.length === 0) return new Map();
    const grouped = await this.prisma.contest.groupBy({
      by: ['leagueId'],
      where: { leagueId: { in: [...leagueIds] }, status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } },
      _count: { _all: true },
    });
    return new Map(grouped.map((row) => [row.leagueId, row._count._all]));
  }

  async hasAnyInLeague(leagueId: string): Promise<boolean> {
    return await this.prisma.contest.findFirst({ where: { leagueId }, select: { id: true } }) !== null;
  }

  async findCurrentByLeague(leagueId: string, now: Date): Promise<ListedContest[]> {
    const rows = await this.prisma.contest.findMany({
      where: currentOfLeagueWhere(leagueId, now, this.typeDefinitions),
      orderBy: { createdAt: 'desc' },
      select: LISTED_CONTEST_SELECT,
    });
    if (rows.length === 0) return [];
    // A league's contests cover the same weeks many times over (#4146). Which slots each covers is
    // read as ids and each Season slot once, not a copy of the slot nested in every contest.
    const covered = await this.prisma.contestSeasonSlot.findMany({
      where: { contestId: { in: rows.map(({ id }) => id) } },
      select: { contestId: true, sportLeagueSeasonCompetitionSlotId: true },
    });
    const seasonSlots = await this.seasons.findListedSlots(covered.map((link) => link.sportLeagueSeasonCompetitionSlotId));
    const slotsById = new Map(seasonSlots.map((seasonSlot) => [seasonSlot.id, seasonSlot]));
    const slotsOf = new Map<string, ListedSeasonSlot[]>(rows.map(({ id }) => [id, []]));
    for (const { contestId, sportLeagueSeasonCompetitionSlotId } of covered) {
      const slot = slotsById.get(sportLeagueSeasonCompetitionSlotId);
      if (slot !== undefined) slotsOf.get(contestId)?.push(slot);
    }
    return rows.map((row) => toListedContest(row, slotsOf.get(row.id) ?? [], this.typeDefinitions));
  }

  async findRunningShapesByLeague(leagueId: string, now: Date): Promise<RunningContestShape[]> {
    const rows = await this.prisma.contest.findMany({
      where: currentOfLeagueWhere(leagueId, now, this.typeDefinitions),
      orderBy: { createdAt: 'desc' },
      select: RUNNING_SHAPE_SELECT,
    });
    return rows.map(toRunningShape);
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
    return sportLeagueIdsOfYears(this.prisma, { leagueId });
  }

  async create(contest: ContestCreate, limits: ContestYearLimits, now: Date, confirmedSameFormatContestIds: readonly string[]): Promise<ContestCreateResult> {
    const { configuration } = contest;
    return forgettingReads(ReadMemoKey.contestConfiguration, () => this.prisma.$transaction(async (tx) => {
      // The league's row lock stops any other contest of the league being made or moved until this
      // one is (#947, #3460), so neither check below can be raced.
      await this.locks.league(contest.leagueId);
      const full = await yearWithoutRoom(tx, contest.leagueId, contest.championshipYear, limits);
      if (full) return full;
      const running = await runningAlready(tx, contest.leagueId, {
        contestType: contest.contestType,
        templateId: configuration.templateId,
        seasonSlotIds: contest.seasonSlotIds,
        ...(contest.squaresGameId !== undefined && { sportEventRoundMatchGameId: contest.squaresGameId }),
      }, now, confirmedSameFormatContestIds, this.typeDefinitions);
      if (running) return running;
      const configurationRowIds = await this.configurationRows.create(configuration.rules, configuration.scoring, configuration.tiebreaker);
      const row = await tx.contest.create({
        data: {
          leagueId: contest.leagueId,
          name: contest.name,
          status: CONTEST_INITIAL_STATUS,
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
              templateId: configuration.templateId,
              ...configurationRowIds,
              minimumEntries: configuration.minimumEntries ?? null,
              maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null,
              totalPrizePoolAmount: configuration.totalPrizePoolAmount ?? null,
            },
          },
        },
        select: CONTEST_ROW_SELECT,
      });
      return { status: 'created' as const, contest: toContestRow(row, this.typeDefinitions) };
    }));
  }

  async findBySportEvent(sportEventId: string, statuses: readonly ContestStatus[]): Promise<ContestWithDraw[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        ...coversEventWhere(sportEventId),
        status: { in: [...statuses] },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CONTEST_WITH_DRAW_SELECT,
    });
    return rows.map((row) => toContestWithDraw(row, this.typeDefinitions));
  }

  async findCoveringEvent(sportEventId: string, statuses: readonly ContestStatus[]): Promise<ContestWithCoverage[]> {
    const rows = await this.prisma.contest.findMany({
      where: { ...coversEventWhere(sportEventId), status: { in: [...statuses] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CONTEST_WITH_COVERAGE_SELECT,
    });
    return rows.map((row) => toContestWithCoverage(row, this.typeDefinitions));
  }

  async findLiveIdsOnEvent(sportEventId: string, contestTypes: readonly ContestType[]): Promise<string[]> {
    const rows = await this.prisma.contest.findMany({
      where: { ...coversEventWhere(sportEventId), status: ContestStatus.ACTIVE, contestType: { in: [...contestTypes] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async countCancellationReach({ sportEventRoundMatchId, gameOneId, squaresStatuses }: { sportEventRoundMatchId: string; gameOneId: string | null; squaresStatuses: readonly ContestStatus[] }): Promise<{ pickContestCount: number; pickCount: number; squaresContestCount: number }> {
    const standingOnMatch = { predictions: { some: { sportEventRoundMatchId, voidedAt: null } } };
    const squaresOnGame = gameOneId === null ? null : { squaresGame: { sportEventRoundMatchGameId: gameOneId }, status: { in: [...squaresStatuses] } };
    // One read of every contest reached: each with its entries holding a standing pick on the match
    // (one pick per entry and match), and whether it is a squares contest the cancellation ends.
    const rows = await this.prisma.contest.findMany({
      where: { OR: [{ entries: { some: standingOnMatch } }, ...(squaresOnGame === null ? [] : [squaresOnGame])] },
      select: {
        status: true,
        squaresGame: { select: { sportEventRoundMatchGameId: true } },
        _count: { select: { entries: { where: standingOnMatch } } },
      },
      relationLoadStrategy: 'join',
    });
    const picked = rows.filter((row) => row._count.entries > 0);
    return {
      pickContestCount: picked.length,
      pickCount: picked.reduce((sum, row) => sum + row._count.entries, 0),
      squaresContestCount: rows.filter((row) => gameOneId !== null && row.squaresGame?.sportEventRoundMatchGameId === gameOneId && squaresStatuses.includes(row.status)).length,
    };
  }

  async findSquaresOnGames(gameIds: readonly string[], statuses: readonly ContestStatus[]): Promise<SquaresContestOnGame[]> {
    if (gameIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: {
        squaresGame: { sportEventRoundMatchGameId: { in: [...gameIds] } },
        status: { in: [...statuses] },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, squaresGame: { select: { sportEventRoundMatchGameId: true } } },
    });
    return rows.flatMap(({ id, squaresGame }) => (squaresGame === null ? [] : [{ id, sportEventRoundMatchGameId: squaresGame.sportEventRoundMatchGameId }]));
  }

  /** The one filter of the list and its count, so the two can never differ: a finished slot's contests never taken in, and any taken in below its revision. */
  private dueOnSeasonSlotWhere(slot: SeasonSlotDue): Prisma.ContestWhereInput {
    return contestsWithSlotRowWhere(slot.seasonSlotId, slot.finished ? { OR: [takenInBelow(slot.resultsRevision), NEVER_TAKEN_IN] } : takenInBelow(slot.resultsRevision));
  }

  async findDueOnSeasonSlot(slot: SeasonSlotDue): Promise<{ id: string; name: string }[]> {
    return this.prisma.contest.findMany({
      where: this.dueOnSeasonSlotWhere(slot),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
  }

  async countDueOnSeasonSlot(slot: SeasonSlotDue): Promise<number> {
    return this.prisma.contest.count({
      where: this.dueOnSeasonSlotWhere(slot),
    });
  }

  async countCoveringSeasonSlot(seasonSlotId: string, statuses: readonly ContestStatus[]): Promise<ContestReach> {
    return this.reachOf(contestsRunBySeasonSlotWhere(seasonSlotId, statuses));
  }

  async countOnEvent(sportEventId: string, statuses: readonly ContestStatus[]): Promise<ContestReach> {
    return this.reachOf({ status: { in: [...statuses] }, seasonSlots: { some: { seasonSlot: { eventSlot: { sportEventId } } } } });
  }

  async countFinishingWithSeasonSlot(seasonSlotId: string, statuses: readonly ContestStatus[]): Promise<SlotFinishReach> {
    const settled = contestsRunBySeasonSlotWhere(seasonSlotId, statuses);
    // Of them, those with no other covered slot still to finish.
    const finished: Prisma.ContestWhereInput = {
      AND: [settled, {
        seasonSlots: { none: { sportLeagueSeasonCompetitionSlotId: { not: seasonSlotId }, seasonSlot: SEASON_SLOT_NOT_OVER_WHERE } },
      }],
    };
    const [settles, finishes] = await Promise.all([this.reachOf(settled), this.reachOf(finished)]);
    return { settles, finishes };
  }

  /** How many contests match, and how many leagues they are in (`ContestReach`, #3300): one count, by league. */
  private async reachOf(where: Prisma.ContestWhereInput): Promise<ContestReach> {
    const byLeague = await this.prisma.contest.groupBy({ by: ['leagueId'], where, _count: { _all: true } });
    return { contests: byLeague.reduce((sum, league) => sum + league._count._all, 0), leagues: byLeague.length };
  }

  async findBySportEvents(sportEventIds: readonly string[]): Promise<ContestWithCoverage[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: coversEventWhere({ in: [...new Set(sportEventIds)] }),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CONTEST_WITH_COVERAGE_SELECT,
    });
    return rows.map((row) => toContestWithCoverage(row, this.typeDefinitions));
  }

  async findLeagueContestsOnSportEvents(leagueId: string, sportEventIds: readonly string[]): Promise<ContestWithCoverage[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, ...coversEventWhere({ in: [...new Set(sportEventIds)] }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CONTEST_WITH_COVERAGE_SELECT,
    });
    return rows.map((row) => toContestWithCoverage(row, this.typeDefinitions));
  }

  async findLeagueCompletedOneEventContests(leagueId: string, sportEventIds: readonly string[]): Promise<Array<Pick<Contest, 'id' | 'name'>>> {
    if (sportEventIds.length === 0) return [];
    return this.prisma.contest.findMany({
      where: {
        leagueId,
        status: ContestStatus.COMPLETED,
        // Every covered slot on one of the events, and at least one: a contest on that event alone.
        OR: [...new Set(sportEventIds)].map((sportEventId) => ({ seasonSlots: { some: { seasonSlot: { eventSlot: { sportEventId } } }, every: { seasonSlot: { eventSlot: { sportEventId } } } } })),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
  }

  async findDraftsLockingBy(query: DraftsLockingByQuery): Promise<ContestWithDraw[]> {
    const rows = await this.prisma.contest.findMany({
      where: draftsLockingByWhere(query),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CONTEST_WITH_DRAW_SELECT,
    });
    return rows.map((row) => toContestWithDraw(row, this.typeDefinitions));
  }

  async findLeagueDraftsLockingBy(leagueId: string, query: DraftsLockingByQuery): Promise<ContestWithDraw[]> {
    const rows = await this.prisma.contest.findMany({
      where: { leagueId, ...draftsLockingByWhere(query) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CONTEST_WITH_DRAW_SELECT,
    });
    return rows.map((row) => toContestWithDraw(row, this.typeDefinitions));
  }

  async findSweepstakesDueForDraw(now: Date): Promise<string[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        contestType: { in: this.typeDefinitions.allDefinitions().filter((definition) => !definition.membersPick).map((definition) => definition.code) },
        // At the lock the go-live job can take the contest live first: a live one undrawn is still dealt (#3078).
        status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] },
        draw: { is: null },
        entries: { some: {} },
        // A covered slot's stored lock has passed (#3078), however long ago (#3107): the draw runs
        // from the lock until it deals, never by a start or the feed's status.
        seasonSlots: { some: { seasonSlot: slotLockedWhere(now) } },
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

  async findReminderCheckDue(contestId: string, now: Date): Promise<ContestWithDraw | null> {
    const row = await this.prisma.contest.findUnique({
      where: { id: contestId, nextReminderAt: { lte: now } },
      select: CONTEST_WITH_DRAW_SELECT,
    });
    return row === null ? null : toContestWithDraw(row, this.typeDefinitions);
  }

  async scheduleReminderCheck({ contestId, at }: ReminderCheck, sweptAt: Date): Promise<void> {
    await this.prisma.contest.updateMany({
      // A check moved past the job's time was rechecked while it ran, so it is kept.
      where: { id: contestId, nextReminderAt: { lte: sweptAt } },
      data: { nextReminderAt: at },
    });
  }

  async recheckRemindersOnEvent(sportEventId: string, at: Date): Promise<void> {
    await this.prisma.contest.updateMany({
      where: { ...openToRecheckWhere(at), ...coversEventWhere(sportEventId) },
      data: { nextReminderAt: at },
    });
  }

  async recheckRemindersOfOpenContests(at: Date): Promise<void> {
    await this.prisma.contest.updateMany({ where: openToRecheckWhere(at), data: { nextReminderAt: at } });
  }

  /**
   * The one write of a contest's status after its creation (#3160): one guarded write. With
   * `jobs`, the jobs for the contests it moved are written in the same transaction, so a move
   * that rolls back queues nothing and a committed one never loses its job.
   */
  async moveStatus(ids: readonly string[], move: ContestStatusMoveWrite): Promise<string[]> {
    if (ids.length === 0) return [];
    const { jobs } = move;
    const write = async (db: Pick<ContestTransactionClient, 'contest'>): Promise<string[]> => {
      const moved = (await db.contest.updateManyAndReturn({
        where: { id: { in: [...ids] }, status: { in: [...move.from] } },
        data: {
          status: move.to,
          ...(move.openedAt && { openedAt: move.openedAt }),
          ...(move.nextReminderAt && { nextReminderAt: move.nextReminderAt }),
          ...(move.endsAt && { endsAt: move.endsAt }),
          ...(move.settledAt && { settledAt: move.settledAt }),
          ...(move.endedEarlyOnContestSeasonSlotId && { endedEarlyOnContestSeasonSlotId: move.endedEarlyOnContestSeasonSlotId }),
        },
        select: { id: true },
      })).map((row) => row.id);
      if (jobs && moved.length > 0) await this.jobQueue.enqueueAll(jobs(moved));
      return moved;
    };
    return forgettingReads(ReadMemoKey.contest, () => (jobs ? this.prisma.$transaction(write) : write(this.prisma)));
  }

  async replaceCoveredSlots(id: string, leagueId: string, seasonSlotIds: readonly string[], whileIn: readonly Contest['status'][], now: Date, confirmedSameFormatContestIds: readonly string[]): Promise<CoveredSlotsReplaceResult> {
    // The league's row lock comes first, as create takes it (#3460), so no contest of the league is
    // made or moved onto the same slots meanwhile. Then the contest row lock, as every entry write and
    // the draw take it (#644), so an entry created meanwhile is either seen here or created after with
    // the new events, and the status read under it is the one the change is made in.
    return forgettingReads(ReadMemoKey.contest, () => this.prisma.$transaction(async (tx) => {
      await this.locks.league(leagueId);
      await this.locks.contest(id);
      // One read under both locks: the contest itself, and the league's other current contests on
      // any of the new slots, which `contestsRunningOnSlots` judges against its contest type and preset.
      const read = await tx.contest.findMany({
        where: { OR: [{ id, leagueId }, { AND: [currentOfLeagueWhere(leagueId, now, this.typeDefinitions), { id: { not: id }, seasonSlots: { some: { sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] } } } }] }] },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          ...RUNNING_SHAPE_SELECT,
          name: true,
          status: true,
          sportLeagueSeasonId: true,
          seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: SLOT_EVENT_SELECT } } },
        },
      });
      const contest = read.find((row) => row.id === id);
      if (contest === undefined) throw new Error(`Contest ${id} is not one of league ${leagueId}'s.`);
      if (!whileIn.includes(contest.status)) return { status: 'notInStatus' as const };
      const running = runningVerdict(contestsRunningOnSlots(read.filter((row) => row.id !== id).map(toNamedRunningShape), { contestType: contest.contestType, templateId: toRunningShape(contest).templateId, seasonSlotIds }), confirmedSameFormatContestIds);
      if (running) return running;
      // Only the slots that change are removed or added (#2014), so an entry keeps its rows for
      // the slots it still covers (#2016); a removed slot's entry rows go with it.
      const kept = new Set(seasonSlotIds);
      await tx.contestSeasonSlot.deleteMany({
        where: { contestId: id, sportLeagueSeasonCompetitionSlotId: { notIn: [...kept] } },
      });
      const had = new Set(contest.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId));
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
      }));
      // The events the contest no longer covers: an entry's picks there go with them.
      const events = new Set(eventIdsInPlayOrder(covered));
      const removed = eventIdsInPlayOrder(contest.seasonSlots).filter((eventId) => !events.has(eventId));
      // Read under the contest's lock, which an entry create takes too. A contest still in Set up
      // has none, so no entry's picks or slot rows to remove or write.
      const entries = await tx.contestEntry.findMany({ where: { contestId: id }, select: { id: true } });
      if (entries.length > 0 && removed.length > 0) {
        // A Season-team pick (#2971) is of no one event, and is dealt only once the contest is
        // past Set up, so none is here to remove.
        await tx.contestEntryPick.deleteMany({
          where: { entry: { contestId: id }, sportEventParticipant: { sportEventId: { in: removed } } },
        });
        await tx.contestEntryRoundMatchPrediction.deleteMany({
          where: { contestEntry: { contestId: id }, sportEventRoundMatch: { sportEventId: { in: removed } } },
        });
      }
      const rowSlotIds = entrySlotIdsOf({ typeDefinition: this.typeDefinitions.definitionOf(contest.contestType), coveredSlots: covered.map((slot, playOrder) => ({ contestSeasonSlotId: slot.id, playOrder })) });
      if (entries.length > 0) {
        await tx.contestEntrySlot.deleteMany({ where: { contestId: id, contestSeasonSlotId: { notIn: rowSlotIds } } });
        const rows = entries.flatMap((entry) => rowSlotIds.map((contestSeasonSlotId) => ({ contestEntryId: entry.id, contestId: id, contestSeasonSlotId })));
        if (rows.length > 0) await createEntrySlots(tx, rows);
      }
      // The contest itself changed, so its `updatedAt` moves, which an open contest page watches (#4095).
      await updateContest(tx, id, {});
      return { status: 'replaced' as const };
    }));
  }

  async delete(id: string): Promise<void> {
    // Delete child records in dependency order before removing the contest
    // The configuration's scoring rules and prize definitions reference it without a cascade,
    // so they go first. Before #247 they were not deleted at all: harmless while no DRAFT contest
    // had a rule, a foreign-key failure once #246 gave every golf configuration one. Entry
    // standings cascade from the contest.
    // The contest row lock comes first, the order a random draw takes it in (#646).
    await forgettingReads([ReadMemoKey.contestConfiguration, ReadMemoKey.contest], () => this.prisma.$transaction(async (tx) => {
      await this.locks.contest(id);
      await tx.contestEntryPick.deleteMany({ where: { entry: { contestId: id } } });
      await tx.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { contestId: id } } });
      await tx.contestEntry.deleteMany({ where: { contestId: id } });
      await deleteContestConfigurations(tx, this.configurationRows, { contestId: id });
      await tx.contest.delete({ where: { id } });
    }));
  }

  async findUnfinishedRankedContests(sportLeagueId: string): Promise<UnfinishedRankedContest[]> {
    const contests = await this.prisma.contest.findMany({
      where: { status: { in: [...UNFINISHED_CONTEST_STATUSES] }, sportLeagueSeason: { sportLeagueId }, ...RANKED_PICK_EM },
      select: { id: true, name: true, configuration: { select: { rulesConfiguration: { select: { pickEm: { select: { rankedTopN: true } } } } } } },
      orderBy: { name: 'asc' },
    });
    return contests.flatMap((contest) => {
      const rankedTopN = contest.configuration?.rulesConfiguration.pickEm?.rankedTopN ?? null;
      return rankedTopN === null ? [] : [{ id: contest.id, name: contest.name, rankedTopN }];
    });
  }

  async findRankedWeeksPastRemoval(weeks: ReadonlyArray<{ sportLeagueSeasonId: string; seasonSlotId: string }>, now: Date): Promise<Set<string>> {
    if (weeks.length === 0) return new Set();
    const slots = await this.prisma.contestSeasonSlot.findMany({
      where: {
        sportLeagueSeasonId: { in: [...new Set(weeks.map((week) => week.sportLeagueSeasonId))] },
        sportLeagueSeasonCompetitionSlotId: { in: [...new Set(weeks.map((week) => week.seasonSlotId))] },
        contest: RANKED_PICK_EM,
        OR: [{ entrySlots: { some: {} } }, { seasonSlot: slotLockedWhere(now) }],
      },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      distinct: ['sportLeagueSeasonCompetitionSlotId'],
    });
    return new Set(slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId));
  }

  async lockRankedContestsOfWeek(week: { sportLeagueSeasonId: string; seasonSlotId: string }): Promise<void> {
    // By the week's Season and slot, the keys a contest's covered slot is indexed by.
    const covered = await this.prisma.contestSeasonSlot.findMany({
      where: { sportLeagueSeasonId: week.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: week.seasonSlotId, contest: RANKED_PICK_EM },
      select: { contestId: true },
      distinct: ['contestId'],
    });
    if (covered.length > 0) await this.locks.contestsAtOnce(covered.map((slot) => slot.contestId));
  }

  async deleteAbandonedDraftsBatch(lastSlotStartedBefore: Date, limit: number): Promise<DeletedDraftContest[]> {
    const where = abandonedDraftWhere(lastSlotStartedBefore);
    const candidates = await this.prisma.contest.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: limit });
    if (candidates.length === 0) return [];
    return this.prisma.$transaction(async (tx) => {
      // The candidates were chosen before the locks. A commissioner may have opened one or given
      // it a later slot meanwhile, so the batch is read again under them.
      await this.locks.contestsAtOnce(candidates.map((contest) => contest.id));
      const drafts = await tx.contest.findMany({
        where: { id: { in: candidates.map((contest) => contest.id) }, ...where },
        select: { id: true, leagueId: true },
        orderBy: { id: 'asc' },
      });
      if (drafts.length === 0) return drafts;
      // The same child-first order `delete` takes, for every draft of the batch at once.
      const contestId = { in: drafts.map((draft) => draft.id) };
      await tx.contestEntryPick.deleteMany({ where: { entry: { contestId } } });
      await tx.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { contestId } } });
      await tx.contestEntry.deleteMany({ where: { contestId } });
      await deleteContestConfigurations(tx, this.configurationRows, { contestId });
      await tx.contest.deleteMany({ where: { id: contestId } });
      return drafts;
    });
  }
}

type DraftsLockingByQuery = Parameters<ContestRepository['findDraftsLockingBy']>[0];

/**
 * The drafts created by `createdBy` covering a slot that locks after `locksAfter` and by `locksBy`
 * (#2694, #3078): by the slot's own stored lock, never its event's start or the feed's status, so a
 * draft on a later slot of an event under way is read. A test slot locks the same way. The sweep
 * works out the draft's own close.
 */
function draftsLockingByWhere({ locksAfter, locksBy, createdBy }: DraftsLockingByQuery): Prisma.ContestWhereInput {
  return {
    status: ContestStatus.DRAFT,
    createdAt: { lte: createdBy },
    seasonSlots: { some: { seasonSlot: slotLockingWithinWhere(locksAfter, locksBy) } },
  };
}

/**
 * A DRAFT contest covering at least one Season slot, every one of which started before the cutoff
 * (#1195, #2976). A draft closes by its own covered slots, never its event's start: on a
 * season-long event whose first slot is long past, a draft on a slot still to come, or
 * one with no start yet, is kept. Which slots count as started is the sport catalog's.
 */
function abandonedDraftWhere(lastSlotStartedBefore: Date): Prisma.ContestWhereInput {
  return {
    status: ContestStatus.DRAFT,
    seasonSlots: {
      some: {},
      every: {
        seasonSlot: seasonSlotStartedBeforeWhere(lastSlotStartedBefore),
      },
    },
  };
}

type ContestWithCoverageRow = Prisma.ContestGetPayload<{ select: typeof CONTEST_WITH_COVERAGE_SELECT }>;
type CoveredSlotRow = ContestWithCoverageRow['seasonSlots'][number];

function toCoveredSlot(covered: CoveredSlotRow, playOrder: number): Omit<ContestCoveredSlot, 'isAfterEnd'> {
  const slot = covered.seasonSlot;
  return {
    playOrder,
    contestSeasonSlotId: covered.id,
    seasonSlotId: covered.sportLeagueSeasonCompetitionSlotId,
    // Settlement saves a count of games on each slot it settles whose games score picks.
    gamesSettled: covered.countedGameCount !== null,
    slotDefinitionId: slot.sportLeagueCompetitionSlotId,
    key: slot.definition.key,
    // A test slot is told apart from its definition's other test slots by its label, beside the
    // round or week it plays (#2696).
    name: slot.label === null ? slot.definition.name : testSlotName({ ...slot.definition, label: slot.label }),
    slotKind: slot.definition.slotKind,
    seriesFormat: slot.seriesFormat,
    canEndTied: slot.definition.canEndTied,
    periods: slotPeriodsOf(slot.definition),
    weekNumber: slot.definition.weekNumber,
    status: slot.status,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
    locksAt: slot.locksAt,
    isTestData: slot.isTestData,
    sportEventId: slot.eventSlot?.sportEventId ?? null,
    competitionCode: slot.definition.competition.code,
    competitionName: slot.definition.competition.name,
  };
}

/** The own columns of a contest read at any depth, as its `ContestRow`, with what its type is (`typeDefinition`, from the reader: no statement). */
function toContestRow(row: Prisma.ContestGetPayload<{ select: typeof CONTEST_ROW_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): ContestRow {
  return {
    id: row.id,
    leagueId: row.leagueId,
    name: row.name,
    status: row.status,
    contestType: row.contestType,
    typeDefinition: typeDefinitions.definitionOf(row.contestType),
    openedAt: row.openedAt ?? undefined,
    endsAt: row.endsAt ?? undefined,
    sportLeagueSeasonId: row.sportLeagueSeasonId,
    championshipYear: row.championshipYear,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The events of covered slots, each once, in the order given: play order, where the slots are in it. */
function eventIdsInPlayOrder(seasonSlots: readonly { seasonSlot: Pick<PlayOrderRow['seasonSlot'], 'eventSlot'> }[]): string[] {
  return [...new Set(seasonSlots.flatMap(({ seasonSlot }) => (seasonSlot.eventSlot ? [seasonSlot.eventSlot.sportEventId] : [])))];
}

function toContestWithCoverage(row: ContestWithCoverageRow, typeDefinitions: ContestTypeDefinitionReader): ContestWithCoverage {
  const seasonSlots = inPlayOrder(row.seasonSlots);
  return {
    ...toContestRow(row, typeDefinitions),
    sportEventIds: eventIdsInPlayOrder(seasonSlots),
    coveredSlotDefinitionIds: seasonSlots.map(({ seasonSlot }) => seasonSlot.sportLeagueCompetitionSlotId),
    coveredSeasonSlotIds: seasonSlots.map((covered) => covered.sportLeagueSeasonCompetitionSlotId),
    // `seasonSlots` are in play order (`inPlayOrder`): each slot's place there is its play order.
    coveredSlots: markSlotsAfterEnd(seasonSlots.map(toCoveredSlot), row.endedEarlyOnContestSeasonSlotId),
  };
}

/** When a contest was drawn: a contest has at most one of the two draws, a random draw's deal or squares' digits. */
function drawnAtOf(row: { draw: { drawnAt: Date } | null; squaresDraw: { drawnAt: Date } | null }): Date | undefined {
  return row.draw?.drawnAt ?? row.squaresDraw?.drawnAt ?? undefined;
}

function toOpenContestWindow(row: Prisma.ContestGetPayload<{ select: typeof OPEN_CONTEST_WINDOW_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): OpenContestWindow {
  const coveredSlots = row.seasonSlots.map(({ seasonSlot }) => ({
    seasonSlotId: seasonSlot.id,
    sportEventId: seasonSlot.eventSlot?.sportEventId ?? null,
    status: seasonSlot.status,
    locksAt: seasonSlot.locksAt,
  }));
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    typeDefinition: typeDefinitions.definitionOf(row.contestType),
    leagueStatus: row.league.status,
    drawnAt: drawnAtOf(row),
    squaresGame: row.squaresGame ? { sportEventRoundMatchGameId: row.squaresGame.sportEventRoundMatchGameId } : undefined,
    sportEventIds: [...new Set(coveredSlots.flatMap(({ sportEventId }) => (sportEventId === null ? [] : [sportEventId])))],
    coveredSlots,
  };
}

function toListedContest(row: Prisma.ContestGetPayload<{ select: typeof LISTED_CONTEST_SELECT }>, covered: readonly ListedSeasonSlot[], typeDefinitions: ContestTypeDefinitionReader): ListedContest {
  const seasonSlots = coveredSlotsInPlayOrder(covered, (place) => ({ place, sportEventId: place.sportEventId }));
  return {
    id: row.id,
    leagueId: row.leagueId,
    name: row.name,
    status: row.status,
    contestType: row.contestType,
    typeDefinition: typeDefinitions.definitionOf(row.contestType),
    championshipYear: row.championshipYear,
    leagueStatus: row.league.status,
    drawnAt: drawnAtOf(row),
    squaresGame: row.squaresGame ? { sportEventRoundMatchGameId: row.squaresGame.sportEventRoundMatchGameId } : undefined,
    ...sportAndSeasonOf(row),
    sportEventIds: [...new Set(seasonSlots.flatMap(({ sportEventId }) => sportEventId ?? []))],
    coveredSlots: seasonSlots.map(({ id, sportEventId, status, startsAt, locksAt, slotKind, weekNumber }, playOrder) => ({ seasonSlotId: id, sportEventId, status, startsAt, locksAt, slotKind, weekNumber, playOrder })),
  };
}

function toContestWithDraw(row: Prisma.ContestGetPayload<{ select: typeof CONTEST_WITH_DRAW_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): ContestWithDraw {
  return {
    ...toContestWithCoverage(row, typeDefinitions),
    leagueStatus: row.league.status,
    drawnAt: drawnAtOf(row),
    squaresGame: row.squaresGame ? { sportEventRoundMatchGameId: row.squaresGame.sportEventRoundMatchGameId } : undefined,
  };
}

function toContestStatusSource(row: Prisma.ContestGetPayload<{ select: typeof CONTEST_STATUS_SOURCE_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): ContestStatusSource {
  const seasonSlots = inPlayOrder(row.seasonSlots);
  return {
    typeDefinition: typeDefinitions.definitionOf(row.contestType),
    drawnAt: drawnAtOf(row),
    squaresGame: row.squaresGame ? { sportEventRoundMatchGameId: row.squaresGame.sportEventRoundMatchGameId } : undefined,
    coveredSlots: seasonSlots.map(({ seasonSlot }, playOrder) => ({
      seasonSlotId: seasonSlot.id,
      sportEventId: seasonSlot.eventSlot?.sportEventId ?? null,
      status: seasonSlot.status,
      startsAt: seasonSlot.startsAt,
      locksAt: seasonSlot.locksAt,
      playOrder,
    })),
  };
}

/** A contest's sport, its Season's and sport league's names, and how it covers the Season. */
function sportAndSeasonOf(row: Pick<Prisma.ContestGetPayload<{ select: typeof CONTEST_WITH_SPORT_SELECT }>, 'sportLeagueSeason' | 'configuration'>) {
  const { name: seasonName, sportLeague } = row.sportLeagueSeason;
  return { sport: sportLeague.sport.sport, sportUrlSegment: sportLeague.sport.urlSegment, seasonName, sportLeagueName: sportLeague.name, coverageMode: row.configuration?.template.coverageMode ?? null };
}

function toContestWithSport(row: Prisma.ContestGetPayload<{ select: typeof CONTEST_WITH_SPORT_SELECT }>, typeDefinitions: ContestTypeDefinitionReader): ContestWithSport {
  return { ...toContestWithDraw(row, typeDefinitions), ...sportAndSeasonOf(row) };
}

/**
 * The different sports leagues of the league's contests (#947), drafts included, by championship
 * year, oldest year first. A contest's Season names its sport league (#2014): joined up
 * from the contest to the Season it belongs to.
 */
async function sportLeagueIdsOfYears(db: Pick<ContestTransactionClient, 'contest'>, where: { leagueId: string; championshipYear?: number }): Promise<ReadonlyMap<number, string[]>> {
  const rows = await db.contest.findMany({
    where,
    select: { championshipYear: true, sportLeagueSeason: { select: SPORT_LEAGUE_OF_SEASON_SELECT } },
    distinct: ['championshipYear', 'sportLeagueSeasonId'],
    orderBy: [{ championshipYear: 'asc' }, { sportLeagueSeasonId: 'asc' }],
  });
  const byYear = new Map<number, Set<string>>();
  for (const { championshipYear, sportLeagueSeason } of rows) byYear.set(championshipYear, (byYear.get(championshipYear) ?? new Set()).add(sportLeagueSeason.sportLeagueId));
  return new Map([...byYear].map(([year, ids]) => [year, [...ids].sort()]));
}

/** The same for one championship year. */
async function sportLeagueIdsByYear(db: Pick<ContestTransactionClient, 'contest'>, leagueId: string, championshipYear: number): Promise<string[]> {
  return (await sportLeagueIdsOfYears(db, { leagueId, championshipYear })).get(championshipYear) ?? [];
}

/** A championship year without room for the contest's sports league, read under the league's row lock. */
async function yearWithoutRoom(
  tx: ContestTransactionClient,
  leagueId: string,
  championshipYear: number,
  limits: ContestYearLimits,
): Promise<ContestYearFull | null> {
  if (limits.sportLeaguesPerYear === null) return null;
  const used = await sportLeagueIdsByYear(tx, leagueId, championshipYear);
  return isOverSportLeagueCap(used, limits.sportLeaguesPerYear, limits.sportLeagueId)
    ? { status: 'sportsLeagueLimitReached', sportLeaguesPerYear: limits.sportLeaguesPerYear, sportLeagueCount: used.length }
    : null;
}


/**
 * The league's current contests (#2693): unfinished, leaving out a draft that can never open
 * (`neverOpeningDraft`). What `findCurrentByLeague` reads, and what a duplicate is looked for in.
 */
function currentOfLeagueWhere(leagueId: string, now: Date, typeDefinitions: ContestTypeDefinitionReader): Prisma.ContestWhereInput {
  return {
    leagueId,
    status: { in: [...UNFINISHED_CONTEST_STATUSES] },
    NOT: neverOpeningDraft(now, leagueId, typeDefinitions),
  };
}

/**
 * Why the league's contests on a contest's slots stop it (#3460, #3468): one of its preset, or
 * others of its format the commissioner has not confirmed. Null when nothing does.
 */
function runningVerdict(running: ContestsRunningOnSlots<RunningContestNamed & { templateId: string }>, confirmedSameFormatContestIds: readonly string[]): ContestAlreadyRunning | ContestSameFormatRunning | null {
  if (running.samePreset) return { status: 'alreadyRunning', contest: running.samePreset };
  const [first, ...rest] = unconfirmedOtherPresets(running, confirmedSameFormatContestIds);
  return first === undefined ? null : { status: 'sameFormatRunning', contests: [first, ...rest] };
}

/**
 * What the league's current contests on a new contest `target`'s slots stop it by (#3460, #3468,
 * `runningVerdict`); null when nothing does. Read under the league's row lock. Only the league's
 * current contests of its type on one of its slots are read, and the rule picks those on exactly them.
 *
 * Due: a draft stops counting as running once its covered slot's lock time passes, which no status
 * records, so the read compares that time with `now`, as `findCurrentByLeague` does.
 */
async function runningAlready(
  tx: ContestTransactionClient,
  leagueId: string,
  target: ContestLikeTarget,
  now: Date,
  confirmedSameFormatContestIds: readonly string[],
  typeDefinitions: ContestTypeDefinitionReader,
): Promise<ContestAlreadyRunning | ContestSameFormatRunning | null> {
  const rows = await tx.contest.findMany({
    where: {
      AND: [currentOfLeagueWhere(leagueId, now, typeDefinitions), {
        contestType: target.contestType,
        seasonSlots: { some: { sportLeagueSeasonCompetitionSlotId: { in: [...target.seasonSlotIds] } } },
      }],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { ...RUNNING_SHAPE_SELECT, name: true },
  });
  return runningVerdict(contestsRunningOnSlots(rows.map(toNamedRunningShape), target), confirmedSameFormatContestIds);
}

/**
 * Writes one contest's columns other than its status, which moves only through `moveStatus`
 * (#3223). With nothing named it moves the contest's `updatedAt` alone, for a change to what it
 * covers or to its configuration (#4095): its id is written as it is, since Prisma sends no
 * statement for an update naming no column. Answers the unsent statement.
 */
export function updateContest(db: Pick<ContestTransactionClient, 'contest'>, id: string, data: WithoutStatus<Prisma.ContestUncheckedUpdateManyInput>): Prisma.PrismaPromise<{ id: string }> {
  return db.contest.update({ where: { id }, data: { id, ...data }, select: { id: true } });
}
