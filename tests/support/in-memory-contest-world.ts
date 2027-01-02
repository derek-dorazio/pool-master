/**
 * A stateful, in-memory contest world for ContestService tests.
 *
 * The repo-fakes in `repo-fakes.ts` answer each call with a canned value, so a test of a
 * multi-step flow (enter, rename, leave, enter again) ends up asserting the calls it scripted.
 * This world keeps rows instead: a write is visible to the next read, and the tests assert the
 * stored state. Each repository mirrors its Prisma adapter's filters and the schema's unique
 * constraints that the flows under test can hit — a fake that is looser than the database hides
 * exactly the defects these tests exist to find. Where a defect lives in the adapter's query
 * itself, it still needs a real-database test; this world cannot see it.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import { RosterPickPool } from '@poolmaster/shared/db';
import { noGames } from './in-memory-match-reads';
import { contestTypeDefinitions, withTypeDefinition } from './contest-type-definitions';
import { unexercised } from './unexercised';
import { NO_BRACKET_SEATS } from './no-bracket-seats';
import { NO_POLLS } from './week-polls';
import { sportEventSlots, sportPlay } from './sport-play';
import type {
  ContestConfigurationRepository,
  ContestEntrySlotStandingRepository,
  ContestEntrySlotStandingResult,
  ContestEntryPickRepository,
  ContestEntryPickWithParticipant,
  ContestEntryRepository,
  ContestEntryStandingRepository,
  ContestEntryStandingResult,
  BracketSettledSeason,
  SettledRosterPicks,
  SettledSlot,
  SettledSlotPick,
  SurvivorSettledSeason,
  SurvivorSettledWeek,
  ContestRepository,
  ContestStatusMoveWrite,
  LeagueMembershipRepository,
  LeagueRepository,
  SportEventRepository,
  SportLeagueRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
  EventSlotPlay,
} from '@poolmaster/shared/db';
import { type BackgroundJobRequest, type Contest, type ContestConfiguration, type ContestEntry, type League, type LeagueMembership, type SportLeagueSeasonSlot, type Squad, type SquadMembership, type User, type ContestEntryRoundMatchPrediction, ContestCutoffKind, markSlotsAfterEnd } from '@poolmaster/shared/domain';
import { sumSlotStandingsByEntry } from './slot-totals';
import { contestEntryRefusal, ContestEntryRefusal, LeagueStatus,
  entrySlotIdsOf,
  hasSportEventStarted,
  contestEntrySlotTiebreaker,
  type ContestEntryStatus,
  ACTIVE_LEAGUE_CONTEST_STATUSES,
  ContestStatus,
  LeagueMembershipStatus,
  LeagueRole,
  isActiveAccount,
  SeasonSlotStatus,
  type SeriesFormat,
  type SlotKind,
  ContestType,
  TemplateCoverageMode,
  Sport,
  SportEventStatus,
  SquadMembershipStatus,
  SquadStatus,
  TeamIconKey } from '@poolmaster/shared/domain';
import { EntriesWithSquads } from '../../packages/core-api/src/modules/contest-entries';
import type { ContestSettlementDeps } from '../../packages/core-api/src/modules/contests/contest-settlement-service';
import type { ComputedLeaderboard, ContestServiceDeps } from '../../packages/core-api/src/modules/contests/service';
import type { SetTier } from '../../packages/core-api/src/modules/events/sport-event-tier-service';
import { buildCoveredSlot, buildLeague, buildUser } from '../factories';
import {
  configurationPartsOf,
  fakeLeagueRepo,
  fakeSportEventRepo,
  fakeUserRepo,
  rowOf,
  withCoverageOf,
  withDrawOf,
  statusSourceOf,
  openWindowOf,
  listedOf,
} from './repo-fakes';
import { CORRECT_PICK_SCORING, DOUBLING_KNOCKOUT_SCORING, PICK_EM_SCORING, SQUARES_SCORING, TEST_SCORING } from './scoring-fixtures';
import type { PlanConfig } from '@poolmaster/shared/dto';
import type { PlanEntitlementsService } from '../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../packages/core-api/src/modules/plans/plan-settings';
import { contestCutoff, cutoffTiming } from '../../packages/core-api/src/modules/contests/entry-window';
import { planEntitlementsOver } from './plan-entitlements';
import type { RosterPickReads } from '../../packages/core-api/src/modules/contest-entry-picks';
import { fieldReads } from './field-reads';
import { TEST_TUNING } from './system-config';
import { InMemoryLeaderboardStore } from '../../packages/core-api/src/modules/contests/leaderboard-cache';
import { SettledBoardParts } from '../../packages/core-api/src/modules/contests/settled-board-parts';
import { sportRowKeys } from './sport-rows';
import { entrySlotOfEventInFixture } from './contest-rows';
import { previousEditionIdsAmong } from './sport-event-rows';
import { sportEventReadsOf, type WholeSportEvent } from './sport-event-reads';
import { takenKeyError } from './unique-key-taken';
import { ReadCache } from '../../packages/core-api/src/core/read-cache';
import { UniqueKey } from '../../packages/core-api/src/core/unique-key-taken';

/** The status an event's slots stand at when it is seeded at a status: what bubbling would have left them at. */
const SEASON_SLOT_STATUS_OF_EVENT: Record<SportEventStatus, SeasonSlotStatus> = {
  [SportEventStatus.DRAFT]: SeasonSlotStatus.SCHEDULED,
  [SportEventStatus.SCHEDULED]: SeasonSlotStatus.SCHEDULED,
  [SportEventStatus.IN_PROGRESS]: SeasonSlotStatus.IN_PROGRESS,
  [SportEventStatus.COMPLETED]: SeasonSlotStatus.COMPLETED,
  [SportEventStatus.CANCELLED]: SeasonSlotStatus.CANCELLED,
};

/** Thrown where Postgres would reject the write with a unique-constraint violation (P2002). */

/**
 * The scoring a configuration of these rules holds when a test gives none: one its contest type
 * takes (#3379), so a read never pairs a type with another type's scoring.
 */
const SCORING_BY_RULES: Record<ContestType, ContestConfiguration['scoring']> = {
  [ContestType.TIERED]: TEST_SCORING,
  [ContestType.BUDGET_PICK]: TEST_SCORING,
  [ContestType.RANDOM_DRAW]: TEST_SCORING,
  [ContestType.CLUTCH_CARD]: TEST_SCORING,
  [ContestType.PICK_EM]: PICK_EM_SCORING,
  [ContestType.BRACKET]: DOUBLING_KNOCKOUT_SCORING,
  [ContestType.SURVIVOR]: CORRECT_PICK_SCORING,
  [ContestType.SQUARES]: SQUARES_SCORING,
};
export class UniqueConstraintViolation extends Error {
  constructor(constraint: string) {
    super(`Unique constraint failed: ${constraint}`);
    this.name = 'UniqueConstraintViolation';
  }
}

const T0 = new Date('2026-04-01T12:00:00Z');

/** The standings and entries as the settlement service holds them too, so it is built from the same object. */
type SettlementStandings = Pick<ContestSettlementDeps, 'standings' | 'slotStandings' | 'entries' | 'slotPlays'>;

export class InMemoryContestWorld {
  readonly contests = new Map<string, Contest>();
  /** How many leaderboard key reads the world has answered: each one's results version. */
  private leaderboardKeyReads = 0;
  /**
   * When the entry reminder sweep next looks at each contest (#1170). A contest added OPEN or
   * ACTIVE is looked at on the first sweep, as the column's backfill leaves contests already open.
   */
  readonly reminderChecks = new Map<string, Date | null>();
  /** The background jobs contest moves wrote with them (#1387), in order. */
  readonly backgroundJobs: BackgroundJobRequest[] = [];
  readonly configurations = new Map<string, ContestConfiguration>();
  readonly entries = new Map<string, ContestEntry>();
  readonly picks = new Map<string, ContestEntryPickWithParticipant>();
  /** Settled per-event standings, keyed by entry and event (#713). */
  readonly slotStandings = new Map<string, ContestEntrySlotStandingResult>();
  /** Each Season slot's results revision, by Season slot; 0 where none is kept (#4553). */
  readonly resultsRevisions = new Map<string, number>();
  /** The revision each covered slot was last taken in at, by covered slot; absent for one never taken in (#4553). */
  readonly settledRevisions = new Map<string, number>();
  /** What each slot's event has played in it, by Season slot, for a test that says a slot's games no longer complete it (#4553); none kept otherwise. */
  readonly slotPlays = new Map<string, EventSlotPlay>();
  /** The Season slots whose status a root admin set by hand (#4553). */
  readonly slotsSetByHand = new Set<string>();
  /** What each covered slot's settle saved on it, by covered slot (#3969). */
  readonly settledSlots = new Map<string, Omit<SettledSlot, 'contestSeasonSlotId'>>();
  /** Survivor's settled season row of each entry's standing, by entry (#3969). */
  readonly survivorSeasons = new Map<string, SurvivorSettledSeason>();
  /** A bracket's settled champion pick of each entry's standing, by entry (#3969). */
  readonly bracketSeasons = new Map<string, BracketSettledSeason>();
  /** Survivor's settled week row of each slot standing, by `entry:covered slot` (#3969). */
  readonly survivorWeeks = new Map<string, SurvivorSettledWeek>();
  /** A roster contest's settled pick results of each slot standing, by `entry:covered slot` (#3970). */
  readonly rosterPicks = new Map<string, SettledRosterPicks>();
  /** The game picks kept beside this world, by `InMemoryGamePicks` (which sets them): what a settled bracket's champions are read from. */
  gamePredictions: ReadonlyMap<string, ContestEntryRoundMatchPrediction> = new Map();
  /** Settled contest standings, one per entry. */
  readonly standings = new Map<string, ContestEntryStandingResult>();
  readonly leagues = new Map<string, League>();
  readonly users = new Map<string, User>();
  readonly memberships = new Map<string, LeagueMembership>();
  readonly squads = new Map<string, Squad>();
  readonly squadMemberships = new Map<string, SquadMembership>();
  /** Loaded field size per sport event — what `countParticipants` answers. */
  readonly fieldSizes = new Map<string, number>();
  readonly sportEvents = new Map<string, WholeSportEvent>();
  /** The sport leagues' names by id; a league left out is named by its id. */
  readonly sportLeagueNames = new Map<string, string>();
  /** Each event's Season slots, one per slot definition it plays (#2014): what a contest covers. */
  /** Each event's Season slots, with the status its games give them: an event seeded under way has its slots under way (#2013). */
  readonly seasonSlots = new Map<string, { sportEventId: string; slotDefinitionId: string; status: SeasonSlotStatus; startsAt?: Date; locksAt?: Date | null; slotKind?: SlotKind; seriesFormat?: SeriesFormat }>();
  /** The event's tiers, per sport event — what `countTiersOfSet` counts. */
  readonly eventTiers = new Map<string, SetTier[]>();
  /** Each contest's expansion bands, in the order they were added (#980); the highest applies. */
  readonly contestExpansions = new Map<string, number[]>();
  /** The PLAN_CONFIG its leagues' plans read (#947): the shipped defaults until a test sets one. */
  planConfig: PlanConfig = PLAN_SETTINGS.defaults('test');

  private sequence = 0;

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  private tick(): Date {
    return new Date(T0.getTime() + this.sequence * 1000);
  }

  // --- Seeding ---

  addLeague(overrides: Partial<League> = {}): League {
    const league = buildLeague({ id: this.nextId('league'), ...overrides });
    this.leagues.set(league.id, league);
    return league;
  }

  addUser(overrides: Partial<User> = {}): User {
    const user = buildUser({ id: this.nextId('user'), ...overrides });
    this.users.set(user.id, user);
    return user;
  }

  addMember(
    leagueId: string,
    userId: string,
    overrides: Partial<LeagueMembership> = {},
  ): LeagueMembership {
    const membership: LeagueMembership = {
      id: this.nextId('membership'),
      leagueId,
      userId,
      role: LeagueRole.MEMBER,
      status: LeagueMembershipStatus.ACTIVE,
      joinedAt: T0,
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
    };
    this.memberships.set(membership.id, membership);
    return membership;
  }

  addSquad(leagueId: string, name: string, overrides: Partial<Squad> = {}): Squad {
    const squad: Squad = {
      id: this.nextId('squad'),
      leagueId,
      createdBy: 'seed',
      name,
      iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
      status: SquadStatus.ACTIVE,
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
    };
    this.squads.set(squad.id, squad);
    return squad;
  }

  addSquadMember(
    squadId: string,
    userId: string,
    overrides: Partial<SquadMembership> = {},
  ): SquadMembership {
    const squad = this.squads.get(squadId);
    if (!squad) throw new Error(`seed: unknown squad ${squadId}`);
    const membership: SquadMembership = {
      id: this.nextId('squad-membership'),
      squadId,
      leagueId: squad.leagueId,
      userId,
      status: SquadMembershipStatus.ACTIVE,
      joinedAt: T0,
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
    };
    this.squadMemberships.set(membership.id, membership);
    return membership;
  }

  /** Raises the contest's cap to `entriesPerContest`, as a contest_expansions row does (#980). */
  addContestExpansion(contestId: string, entriesPerContest: number): void {
    this.contestExpansions.set(contestId, [...(this.contestExpansions.get(contestId) ?? []), entriesPerContest]);
  }

  /** An event's Season slots, in the order they were added: a game seeded on the event plays the first. */
  seasonSlotIdsOfEvent(sportEventId: string): string[] {
    return this.slotsOfEvents([sportEventId]);
  }

  /** The events' Season slots, in event order: a contest on them covers them whole. */
  private slotsOfEvents(sportEventIds: readonly string[]): string[] {
    return sportEventIds.flatMap((sportEventId) => [...this.seasonSlots]
      .filter(([, slot]) => slot.sportEventId === sportEventId)
      .map(([seasonSlotId]) => seasonSlotId));
  }

  /** The slots an entry of the contest gets a row on (`entrySlotIdsOf`), as the service hands them to the create. */
  entrySlotIdsOfContest(contestId: string): string[] {
    const contest = this.contests.get(contestId);
    if (!contest) throw new Error(`No contest ${contestId}`);
    return entrySlotIdsOf(contest);
  }

  /** The coverage a contest on these events reads: every Season slot of theirs (`addContest`'s default). */
  coverageOfEvents(sportEventIds: readonly string[]): Pick<Contest, 'sportEventIds' | 'coveredSeasonSlotIds' | 'coveredSlotDefinitionIds' | 'coveredSlots'> {
    return this.coverageOf(this.slotsOfEvents(sportEventIds));
  }

  /** A contest's events and coverage from its covered Season slots, as the adapter reads them. */
  private coverageOf(seasonSlotIds: readonly string[]): Pick<Contest, 'sportEventIds' | 'coveredSeasonSlotIds' | 'coveredSlotDefinitionIds' | 'coveredSlots'> {
    const slots = seasonSlotIds.flatMap((seasonSlotId) => {
      const slot = this.seasonSlots.get(seasonSlotId);
      return slot ? [{ seasonSlotId, ...slot }] : [];
    });
    return {
      sportEventIds: [...new Set(slots.map((slot) => slot.sportEventId))],
      coveredSeasonSlotIds: [...seasonSlotIds],
      coveredSlotDefinitionIds: slots.map((slot) => slot.slotDefinitionId),
      // A synced slot's start is its first game's, written by the sync; here a slot given no start of its own starts with its event.
      coveredSlots: slots.map((slot) => buildCoveredSlot({ ...slot, startsAt: slot.startsAt ?? this.sportEvents.get(slot.sportEventId)?.startDate ?? null })),
    };
  }

  /** Seeds a contest; one given its events and no coverage covers every slot of its events. */
  addContest(leagueId: string, overrides: Partial<Contest> = {}): Contest {
    const coverage = overrides.coveredSeasonSlotIds !== undefined
      ? this.coverageOf(overrides.coveredSeasonSlotIds)
      : this.coverageOf(this.slotsOfEvents(overrides.sportEventIds ?? []));
    const contest: Contest = withTypeDefinition({
      id: this.nextId('contest'),
      leagueId,
      leagueStatus: this.leagues.get(leagueId)?.status ?? LeagueStatus.ACTIVE,
      name: 'Masters Pool',
      sportLeagueSeasonId: 'season-2026',
      championshipYear: 2026,
      status: ContestStatus.OPEN,
      contestType: ContestType.TIERED,
      sport: Sport.GOLF,
      sportUrlSegment: sportRowKeys(Sport.GOLF).urlSegment,
      seasonName: '2026',
      sportLeagueName: 'PGA Tour',
      coverageMode: null,
      drawnAt: undefined,
      squaresGame: undefined,
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
      ...coverage,
      // An override's events stand where its events have no slot in the world.
      sportEventIds: coverage.sportEventIds.length > 0 ? coverage.sportEventIds : (overrides.sportEventIds ?? []),
    });
    this.contests.set(contest.id, contest);
    if (contest.status === ContestStatus.OPEN || contest.status === ContestStatus.ACTIVE) {
      this.reminderChecks.set(contest.id, new Date(0));
    }
    return contest;
  }

  addConfiguration(
    contestId: string,
    overrides: Partial<ContestConfiguration> = {},
  ): ContestConfiguration {
    const configuration: ContestConfiguration = {
      id: this.nextId('configuration'),
      contestId,
      templateId: 'template-tiered',
      coverageMode: TemplateCoverageMode.ONE_SLOT,
      // A managed tiered configuration stores picks per tier, never a roster size (#479).
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
      maxEntriesPerSquad: null,
      // A configuration has no tiebreaker unless the test gives it one (#2018).
      tiebreaker: null,
      // A pick'em scores its correct picks straight up, a survivor its correct picks with no
      // settings, as their setups do (#2018); any other test scores golf unless it says.
      scoring: SCORING_BY_RULES[overrides.rules?.contestType ?? ContestType.TIERED],
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
    };
    this.configurations.set(configuration.id, configuration);
    // A contest's coverage mode is its configuration's template's, as the contest reads join it.
    const contest = this.contests.get(contestId);
    if (contest !== undefined) this.contests.set(contestId, { ...contest, coverageMode: configuration.coverageMode });
    return configuration;
  }

  /** Seeds the contest's sport event with a loaded field. Only what the entry rules read matters. */
  addSportEvent(overrides: Partial<WholeSportEvent> & { startDate: Date }): WholeSportEvent {
    const event = {
      id: this.nextId('event'),
      sportLeagueId: 'pga-tour',
      sportLeagueName: this.sportLeagueNameOf(overrides.sportLeagueId ?? 'pga-tour'),
      name: 'The Masters',
      sport: Sport.GOLF,
      sportUrlSegment: sportRowKeys(overrides.sport ?? Sport.GOLF).urlSegment,
      status: SportEventStatus.SCHEDULED,
      createdAt: T0,
      updatedAt: T0,
      slotDefinitions: sportEventSlots(overrides.sport ?? Sport.GOLF),
      // A league no provider syncs, unless the test says which kinds are fed.
      kindSyncProviders: [],
      ...sportPlay(overrides.sport ?? Sport.GOLF),
      ...overrides,
    } as WholeSportEvent;
    this.sportEvents.set(event.id, event);
    for (const definition of event.slotDefinitions) {
      this.seasonSlots.set(this.nextId('season-slot'), { sportEventId: event.id, slotDefinitionId: definition.id, status: SEASON_SLOT_STATUS_OF_EVENT[event.status] });
    }
    this.fieldSizes.set(event.id, 40);
    return event;
  }

  /**
   * Moves an event to `status`, and its Season slots with it, as the slot refresh moves a weekly
   * event's one slot with its games; each contest's covered slots read the new status.
   */
  setEventStatus(sportEventId: string, status: SportEventStatus, startedAt?: Date): void {
    const event = this.sportEvents.get(sportEventId);
    if (event === undefined) throw new Error(`No event ${sportEventId}`);
    // `startedAt` moves the event's start, and its slots' posted start, to when it began: a slot
    // starts by its posted start alone, never by its status (#3010).
    // The lock passed by then too: a test starting an event means its contests locked (#3078).
    const started = startedAt === undefined ? {} : { startsAt: startedAt, locksAt: startedAt };
    this.sportEvents.set(sportEventId, { ...event, status, ...(startedAt !== undefined && { startDate: startedAt }) });
    const slotStatus = SEASON_SLOT_STATUS_OF_EVENT[status];
    for (const [id, slot] of this.seasonSlots) if (slot.sportEventId === sportEventId) this.seasonSlots.set(id, { ...slot, status: slotStatus, ...started });
    for (const [id, contest] of this.contests) {
      this.contests.set(id, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => (slot.sportEventId === sportEventId ? { ...slot, status: slotStatus, ...started } : slot)) });
    }
  }

  /** Gives an event one more Season slot, with its own start and status (an event's own slots start with it). */
  addSeasonSlot(sportEventId: string, slot: { startsAt: Date; status: SeasonSlotStatus }): string {
    const id = this.nextId('season-slot');
    this.seasonSlots.set(id, { sportEventId, slotDefinitionId: this.nextId('definition'), ...slot });
    return id;
  }

  /** An event's Season slots as the repository reads them: what the "has it started" rule reads. */
  private seasonSlotsOf(sportEventId: string): SportLeagueSeasonSlot[] {
    const event = this.sportEvents.get(sportEventId);
    return [...this.seasonSlots].filter(([, slot]) => slot.sportEventId === sportEventId).map(([id, slot]) => ({
      id,
      slotDefinitionId: slot.slotDefinitionId,
      status: slot.status,
      startsAt: slot.startsAt ?? event?.startDate ?? null,
      locksAt: slot.locksAt !== undefined ? slot.locksAt : slot.startsAt ?? event?.startDate ?? null,
      isTestData: false,
    }) as SportLeagueSeasonSlot);
  }

  /** Whether a slot of the event, not cancelled, has a posted start after `after` and by `by` (#3010): the adapter's filter. */
  private hasSlotStillToStartWithin(sportEventId: string, { after, by }: { after: Date; by: Date }): boolean {
    return this.seasonSlotsOf(sportEventId).some((slot) => (
      slot.startsAt !== null && slot.startsAt > after && slot.startsAt <= by && slot.status !== SeasonSlotStatus.CANCELLED));
  }

  /** Seeds an event's tiers, numbered 1..tierCount. A tiered roster is tierCount × picksPerTier. */
  addEventTiers(sportEventId: string, tierCount: number): SetTier[] {
    const tiers = Array.from({ length: tierCount }, (_, index): SetTier => ({
      id: this.nextId('tier'),
      sportEventId,
      sportEventSlotId: this.nextId('event-slot'),
      seasonSlotId: this.nextId('season-slot'),
      tierKey: `tier-${index + 1}`,
      tierNumber: index + 1,
      createdAt: T0,
      updatedAt: T0,
    }));
    this.eventTiers.set(sportEventId, tiers);
    return tiers;
  }

  /**
   * Seeds a pick directly; production picks come only through ContestEntryPickService. The pick
   * is in `sportEventId`, or by default the first event of the entry's contest.
   */
  addPick(entryId: string, sportEventParticipantId: string, sportEventId?: string): ContestEntryPickWithParticipant {
    const contestId = this.entries.get(entryId)?.contestId;
    const pick: ContestEntryPickWithParticipant = {
      id: this.nextId('pick'),
      entryId,
      sportEventId: sportEventId
        ?? (contestId !== undefined ? this.contests.get(contestId)?.sportEventIds.at(0) : undefined)
        ?? 'event-unset',
      sportEventParticipantId,
      isAutoPicked: false,
      pickedAt: this.tick(),
      createdAt: T0,
      updatedAt: T0,
      participant: {
        participantId: `participant-of-${sportEventParticipantId}`,
        participantName: `Golfer ${sportEventParticipantId}`,
      },
    };
    this.picks.set(pick.id, pick);
    return pick;
  }

  /** The stored entries of one squad in one contest, in entry-number order. */
  entriesOf(contestId: string, squadId: string): ContestEntry[] {
    return [...this.entries.values()]
      .filter((entry) => entry.contestId === contestId && entry.squadId === squadId)
      .sort((left, right) => left.entryNumber - right.entryNumber);
  }

  // --- Repositories ---

  private byEntryOrder(left: ContestEntry, right: ContestEntry): number {
    return left.entryNumber - right.entryNumber
      || left.createdAt.getTime() - right.createdAt.getTime();
  }


  /** A draft past every cutoff, as the current contest list leaves it out (#1217). */
  private canNeverOpen(contest: Contest, now: Date): boolean {
    const events = contest.sportEventIds.flatMap((id) => this.sportEvents.get(id) ?? []);
    if (events.some((event) => event.status === SportEventStatus.COMPLETED || event.status === SportEventStatus.CANCELLED)) {
      return true;
    }
    const cutoff = contestCutoff(contest);
    return cutoff.kind === ContestCutoffKind.FIRST_COVERED_GAME && events.some((event) => hasSportEventStarted(cutoffTiming(cutoff, event, []), now));
  }


  /** As the Prisma read: drafts made by `createdBy` with a covered slot, not cancelled, locking after `locksAfter` and by `locksBy` (#3078). */
  private draftsLockingBy({ locksAfter, locksBy, createdBy }: Parameters<ContestRepository['findDraftsLockingBy']>[0]): Contest[] {
    return [...this.contests.values()].filter((contest) =>
      contest.status === ContestStatus.DRAFT && contest.createdAt <= createdBy
      && contest.coveredSlots.some((slot) => slot.status !== SeasonSlotStatus.CANCELLED && slot.locksAt !== null && slot.locksAt > locksAfter && slot.locksAt <= locksBy));
  }
  contestRepo(): ContestRepository {
    return {
      hasAnyInLeague: async (leagueId) => [...this.contests.values()].some((contest) => contest.leagueId === leagueId),
      findRowById: async (id) => rowOf(this.contests.get(id) ?? null),
      // The world's contests are made from no template it keeps, so none covers a whole Season.
      findWithCoverageById: async (id) => withCoverageOf(this.contests.get(id) ?? null),
      findWithDrawById: async (id) => withDrawOf(this.contests.get(id) ?? null),
      findStatusSourceById: async (id) => statusSourceOf(this.contests.get(id) ?? null),
      findWithSportById: async (id) => {
        const contest = this.contests.get(id);
        const withDraw = withDrawOf(contest ?? null);
        return contest === undefined || withDraw === null ? null : { ...withDraw, sport: contest.sport, sportUrlSegment: contest.sportUrlSegment, seasonName: contest.seasonName, sportLeagueName: contest.sportLeagueName, coverageMode: contest.coverageMode };
      },
      findRowsByIds: async (ids) => ids.flatMap((id) => rowOf(this.contests.get(id) ?? null) ?? []),
      findWithDrawByIds: async (ids) => ids.flatMap((id) => withDrawOf(this.contests.get(id) ?? null) ?? []),
      // The world tracks no results versions (its tests keep matches and scores in fixtures of
      // their own), so each key read reports results newer than the last: with no late board sent
      // (`leaderboardCacheMaxStaleMs` 0 below), every read computes its board, as the world's tests
      // expect. The cache itself is tested in leaderboard-cache.test and against Postgres.
      findLeaderboardInputVersions: async (contestIds) => contestIds.flatMap((contestId) => {
        const contest = this.contests.get(contestId);
        if (contest === undefined) return [];
        const entryTimes = [...this.entries.values()].filter((entry) => entry.contestId === contestId).map((entry) => entry.updatedAt.getTime());
        return [{
          contestId,
          contestUpdatedAt: contest.updatedAt,
          entryCount: entryTimes.length,
          latestEntryUpdatedAt: entryTimes.length === 0 ? null : new Date(Math.max(...entryTimes)),
          // The world keeps entry slots on their entries.
          latestEntrySlotUpdatedAt: null,
          // A new standing time on every read computes every board, so no other version is needed.
          latestTeamUpdatedAt: null,
          sportLeagueUpdatedAt: contest.updatedAt,
          latestStandingUpdatedAt: new Date((this.leaderboardKeyReads += 1)),
          events: [...new Set(contest.coveredSlots.flatMap((slot) => (slot.sportEventId === null ? [] : [slot.sportEventId])))].map((sportEventId) => ({ sportEventId, resultsVersion: 0, scheduleVersion: 0, fieldVersion: 0 })),
        }];
      }),
      countActiveByLeagues: unexercised('ContestRepository.countActiveByLeagues'),
      findSquadsHoldingEntries: unexercised('ContestRepository.findSquadsHoldingEntries'),
      findOpenWindowsByLeague: async (leagueId) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId && contest.status === ContestStatus.OPEN)
          .sort(newestFirst).map(openWindowOf),
      findCurrentEnteredBySquad: async (squadId) =>
        [...this.contests.values()].filter((contest) => ACTIVE_LEAGUE_CONTEST_STATUSES.includes(contest.status)
          && this.entriesOf(contest.id, squadId).length > 0).sort(newestFirst).flatMap((contest) => withDrawOf(contest) ?? []),
      findCurrentByLeague: async (leagueId, now) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId
          && contest.status !== ContestStatus.COMPLETED
          && !(contest.status === ContestStatus.DRAFT && this.canNeverOpen(contest, now))).sort(newestFirst).map(listedOf),
      findRunningShapesByLeague: async (leagueId, now) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId
          && contest.status !== ContestStatus.COMPLETED
          && !(contest.status === ContestStatus.DRAFT && this.canNeverOpen(contest, now))).sort(newestFirst)
          .map(({ id, contestType, coveredSeasonSlotIds, squaresGame }) => ({ id, contestType, coveredSeasonSlotIds, squaresGame, templateId: this.presetOf(id) })),
      findOpenByLeague: unexercised('ContestRepository.findOpenByLeague'),
      findSportLeagueIdsByYear: unexercised('ContestRepository.findSportLeagueIdsByYear'),
      findSportLeagueIdsOfEveryYear: unexercised('ContestRepository.findSportLeagueIdsOfEveryYear'),
      findBySportEvent: async (sportEventId, statuses) =>
        [...this.contests.values()].filter((contest) =>
          contest.sportEventIds.includes(sportEventId) && statuses.includes(contest.status)).sort(oldestFirst),
      findCoveringEvent: async (sportEventId, statuses) =>
        [...this.contests.values()].filter((contest) =>
          contest.sportEventIds.includes(sportEventId) && statuses.includes(contest.status)).sort(oldestFirst).flatMap((contest) => withCoverageOf(contest) ?? []),
      findLiveIdsOnEvent: async (sportEventId, contestTypes) =>
        [...this.contests.values()].filter((contest) => contest.sportEventIds.includes(sportEventId)
          && contest.status === ContestStatus.ACTIVE && contestTypes.includes(contest.contestType)).sort(oldestFirst).map((contest) => contest.id),
      findSquaresOnGames: async (gameIds, statuses) =>
        [...this.contests.values()].filter((contest) =>
          contest.squaresGame !== undefined && gameIds.includes(contest.squaresGame.sportEventRoundMatchGameId)
          && statuses.includes(contest.status)).sort(oldestFirst)
          .flatMap(({ id, squaresGame }) => (squaresGame === undefined ? [] : [{ id, sportEventRoundMatchGameId: squaresGame.sportEventRoundMatchGameId }])),
      countCancellationReach: unexercised('ContestRepository.countCancellationReach'),
      findDueOnSeasonSlot: unexercised('ContestRepository.findDueOnSeasonSlot'),
      countDueOnSeasonSlot: unexercised('ContestRepository.countDueOnSeasonSlot'),
      countCoveringSeasonSlot: unexercised('ContestRepository.countCoveringSeasonSlot'),
      countOnEvent: unexercised('ContestRepository.countOnEvent'),
      countFinishingWithSeasonSlot: unexercised('ContestRepository.countFinishingWithSeasonSlot'),
      findBySportEvents: async (sportEventIds) =>
        [...this.contests.values()].filter((contest) => contest.sportEventIds.some((sportEventId) => sportEventIds.includes(sportEventId))).sort(oldestFirst),
      findLeagueContestsOnSportEvents: async (leagueId, sportEventIds) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId && contest.sportEventIds.some((sportEventId) => sportEventIds.includes(sportEventId))).sort(oldestFirst),
      findLeagueCompletedOneEventContests: async (leagueId, sportEventIds) => [...this.contests.values()]
        .filter((contest) => contest.leagueId === leagueId && contest.status === ContestStatus.COMPLETED && contest.sportEventIds.length === 1 && sportEventIds.includes(contest.sportEventIds[0] ?? ''))
        .sort(oldestFirst)
        .map(({ id, name }) => ({ id, name })),
      findDraftsLockingBy: async (query) => this.draftsLockingBy(query).sort(oldestFirst),
      findLeagueDraftsLockingBy: async (leagueId, query) => this.draftsLockingBy(query).filter((contest) => contest.leagueId === leagueId).sort(oldestFirst),
      findSweepstakesDueForDraw: unexercised('ContestRepository.findSweepstakesDueForDraw'),
      findReminderCheckIdsDue: async (now) => [...this.reminderChecks]
        .flatMap(([contestId, at]) => (at !== null && at <= now && this.contests.has(contestId) ? [{ contestId, at }] : []))
        .sort((left, right) => left.at.getTime() - right.at.getTime())
        .map(({ contestId }) => contestId),
      findReminderCheckDue: async (contestId, now) => {
        const at = this.reminderChecks.get(contestId);
        return at !== undefined && at !== null && at <= now ? this.contests.get(contestId) ?? null : null;
      },
      scheduleReminderCheck: async ({ contestId, at }, sweptAt) => {
        const current = this.reminderChecks.get(contestId);
        if (current !== undefined && current !== null && current <= sweptAt) this.reminderChecks.set(contestId, at);
      },
      recheckRemindersOnEvent: async (sportEventId, at) => this.recheckOpenContests((contest) => contest.sportEventIds.includes(sportEventId), at),
      recheckRemindersOfOpenContests: async (at) => this.recheckOpenContests(() => true, at),
      // The world records no draw rows, so none owes its receipts.
      create: unexercised('ContestRepository.create'),
      replaceCoveredSlots: unexercised('ContestRepository.replaceCoveredSlots'),
      moveStatus: async (ids, move) => this.transitionContests(ids, move),
      delete: async (id) => {
        this.contests.delete(id);
      },
      // The world holds no ranked pick'em: none waits on a poll, and no week has one to lock.
      findUnfinishedRankedContests: unexercised('ContestRepository.findUnfinishedRankedContests'),
      findRankedWeeksPastRemoval: unexercised('ContestRepository.findRankedWeeksPastRemoval'),
      lockRankedContestsOfWeek: unexercised('ContestRepository.lockRankedContestsOfWeek'),
      // A draft ages by its covered slots' own starts, never its events' (#2976); this world's slots are synced.
      deleteAbandonedDraftsBatch: async (lastSlotStartedBefore, limit) => {
        const abandoned = [...this.contests.values()]
          .filter((contest) => contest.status === ContestStatus.DRAFT
            && contest.coveredSlots.length > 0
            && contest.coveredSlots.every((slot) => slot.startsAt !== null && new Date(slot.startsAt) < lastSlotStartedBefore))
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, limit);
        for (const contest of abandoned) this.contests.delete(contest.id);
        return abandoned.map((contest) => ({ id: contest.id, leagueId: contest.leagueId }));
      },
    };
  }

  /** The preset a contest was made from: its configuration's template, as the adapter reads it with the contest. */
  private presetOf(contestId: string): string {
    const configuration = [...this.configurations.values()].find((row) => row.contestId === contestId);
    if (!configuration) throw new Error(`Contest ${contestId} has no configuration.`);
    return configuration.templateId;
  }

  configurationRepo(): ContestConfigurationRepository {
    const findForEditByContest = async (contestId: string) =>
      [...this.configurations.values()].find((row) => row.contestId === contestId) ?? null;
    return {
      ...configurationPartsOf(findForEditByContest),
      findForEditByContest,
      editSettings: async (id, { contestName, ...edit }) => {
        const existing = this.configurations.get(id);
        if (!existing) throw new Error(`Record to update not found: configuration ${id}`);
        const updated = { ...existing, ...edit };
        this.configurations.set(id, updated);
        const contest = this.contests.get(existing.contestId);
        if (contest && contestName !== undefined) this.contests.set(contest.id, { ...contest, name: contestName });
        return updated;
      },
    };
  }

  private patchMembership(id: string, change: Partial<LeagueMembership>): LeagueMembership {
    const existing = this.memberships.get(id);
    if (!existing) throw new Error(`Record to update not found: membership ${id}`);
    const updated = { ...existing, ...change };
    this.memberships.set(id, updated);
    return updated;
  }

  private patchSquad(id: string, change: Partial<Squad>): Squad {
    const existing = this.squads.get(id);
    if (!existing) throw new Error(`Record to update not found: squad ${id}`);
    const updated = { ...existing, ...change };
    this.squads.set(id, updated);
    return updated;
  }

  private squadStatusOf(squadId: string): SquadStatus | null {
    return this.squads.get(squadId)?.status ?? null;
  }

  private patchSquadMembership(id: string, change: Partial<SquadMembership>): SquadMembership {
    const existing = this.squadMemberships.get(id);
    if (!existing) throw new Error(`Record to update not found: squad membership ${id}`);
    const updated = { ...existing, ...change };
    this.squadMemberships.set(id, updated);
    return updated;
  }

  /**
   * Sets an entry's status for one slot as a submit or a pick change writes it: `submittedAt`
   * stamped for SUBMITTED, cleared for DRAFT, the row's tiebreaker kept. Test setup, and the
   * game-picks fake's write.
   */
  setEntrySlotStatus(id: string, contestSeasonSlotId: string, status: ContestEntryStatus, at: Date): ContestEntry {
    const existing = this.entries.get(id);
    if (!existing) throw new Error(`Record to update not found: entry ${id}`);
    const kept = existing.slots.find((row) => row.contestSeasonSlotId === contestSeasonSlotId)?.tiebreakerValue;
    const slot = {
      contestSeasonSlotId,
      status,
      ...(status === 'SUBMITTED' && { submittedAt: at }),
      ...(kept !== undefined && { tiebreakerValue: kept }),
    };
    const updated: ContestEntry = {
      ...existing,
      slots: [...existing.slots.filter((row) => row.contestSeasonSlotId !== contestSeasonSlotId), slot],
    };
    this.entries.set(id, updated);
    return updated;
  }

  /** Sets an entry's status for the slot holding one of its contest's events (`entrySlotOfEventInFixture`). */
  setEntryEventStatus(id: string, sportEventId: string, status: ContestEntryStatus, at: Date): ContestEntry {
    const contest = this.contests.get(this.entries.get(id)?.contestId ?? '');
    const slotId = contest ? entrySlotOfEventInFixture(contest, sportEventId) : null;
    if (slotId === null) throw new Error(`No entry slot for event ${sportEventId} on entry ${id}`);
    return this.setEntrySlotStatus(id, slotId, status, at);
  }

  /** Whether another of the team's entries in the contest holds `name`, case ignored (citext, #3151). */
  private entryNameTaken(contestId: string, squadId: string, name: string, exceptId: string | null): boolean {
    const key = name.toLowerCase();
    return [...this.entries.values()].some((entry) => entry.contestId === contestId && entry.squadId === squadId
      && entry.id !== exceptId && entry.name.toLowerCase() === key);
  }

  /** Has the reminder sweep look again at `at` at the open and live contests `named` picks. */
  private recheckOpenContests(named: (contest: Contest) => boolean, at: Date): void {
    for (const contest of this.contests.values()) {
      if (named(contest) && (contest.status === ContestStatus.OPEN || contest.status === ContestStatus.ACTIVE)) this.reminderChecks.set(contest.id, at);
    }
  }

  /** The contest's entries as a board lists them. */
  private entriesInOrder(contestId: string): ContestEntry[] {
    return [...this.entries.values()].filter((entry) => entry.contestId === contestId).sort((left, right) => this.byEntryOrder(left, right));
  }

  /** The contest's entries that submitted the slot, as a board lists them. */
  private submittedForSlot(contestId: string, contestSeasonSlotId: string): ContestEntry[] {
    return this.entriesInOrder(contestId).filter((entry) => entry.slots.some((slot) => slot.contestSeasonSlotId === contestSeasonSlotId && slot.status === 'SUBMITTED'));
  }

  /** The contest's entries that submitted any slot, as a board lists them. */
  private submittedAnySlot(contestId: string): ContestEntry[] {
    return this.entriesInOrder(contestId).filter((entry) => entry.slots.some((slot) => slot.status === 'SUBMITTED'));
  }

  /** The contests' entries by contest id, as the adapter's `contestId` order gives them. */
  private inContestOrder(contestIds: readonly string[], entriesOf: (contestId: string) => ContestEntry[]): ContestEntry[] {
    return [...contestIds].sort(compareIds).flatMap(entriesOf);
  }

  /** The app's own join of this world's entries with its squads' names. */
  entriesWithSquads(): EntriesWithSquads {
    return new EntriesWithSquads({ entries: this.entryRepo(), squads: this.squadRepo() });
  }

  entryRepo(): ContestEntryRepository {
    return {
      findById: async (id) => this.entries.get(id) ?? null,
      findToDeal: async (contestId) => [...this.entries.values()].filter((entry) => entry.contestId === contestId),
      findByContest: async (contestId) =>
        [...this.entries.values()].filter((entry) => entry.contestId === contestId),
      findToRemind: async (contestId) =>
        [...this.entries.values()].filter((entry) => entry.contestId === contestId)
          .map(({ id, squadId, slots }) => ({ id, squadId, slots: slots.map(({ contestSeasonSlotId, status }) => ({ contestSeasonSlotId, status })) })),
      findOnRosterBoards: async (contestIds) => this.inContestOrder(contestIds, (contestId) => this.entriesInOrder(contestId).filter((entry) =>
        entry.slots.some((slot) => slot.status === 'SUBMITTED') || [...this.slotStandings.values()].some((standing) => standing.contestEntryId === entry.id))),
      findSubmittedOfSlot: async (contestId, contestSeasonSlotId) => this.submittedForSlot(contestId, contestSeasonSlotId),
      findSubmitted: async (contestId) => this.submittedAnySlot(contestId),
      findSubmittedOfContests: async (contestIds) => this.inContestOrder(contestIds, (contestId) => this.submittedAnySlot(contestId)),
      findNamesByContest: async (contestId) =>
        this.entriesInOrder(contestId).map(({ id, squadId, entryNumber, name }) => ({ id, squadId, entryNumber, name })),
      findNameInContest: async (contestId, entryId) =>
        this.entriesInOrder(contestId).filter((entry) => entry.id === entryId).map(({ id, squadId, entryNumber, name }) => ({ id, squadId, entryNumber, name })).at(0) ?? null,
      findListedTo: async (contestId, viewerSquadId) =>
        [...this.entries.values()]
          .filter((entry) => entry.contestId === contestId
            && (entry.squadId === viewerSquadId || entry.slots.some((slot) => slot.status === 'SUBMITTED')))
          .sort((left, right) => this.byEntryOrder(left, right))
          .map(({ id, name, squadId, slots }) => ({ id, name, squadId, hasEntered: slots.some((slot) => slot.status === 'SUBMITTED') })),
      findListedOnGrid: unexercised('ContestEntryRepository.findListedOnGrid'),
      findEntrants: async (contestId) =>
        [...this.entries.values()]
          .filter((entry) => entry.contestId === contestId && entry.slots.some((slot) => slot.status === 'SUBMITTED'))
          .map(({ id, squadId }) => ({ id, squadId })),
      findEntrantsOfSlot: async (contestSeasonSlotId) =>
        [...this.entries.values()]
          .filter((entry) => entry.slots.some((slot) => slot.contestSeasonSlotId === contestSeasonSlotId && slot.status === 'SUBMITTED'))
          .map(({ id, squadId }) => ({ id, squadId })),
      findWithTiebreakerGuessOnSlot: async (contestSeasonSlotId) =>
        [...this.entries.values()]
          .filter((entry) => contestEntrySlotTiebreaker(entry, contestSeasonSlotId) !== null)
          .map(({ id, squadId }) => ({ id, squadId })),
      holdsABox: unexercised('ContestEntryRepository.holdsABox'),
      isEntryOfSquad: async (entryId, contestId, squadId) => {
        const entry = this.entries.get(entryId);
        return entry?.contestId === contestId && entry.squadId === squadId;
      },
      findIdsByContestAndSquad: async (contestId, squadId) =>
        [...this.entries.values()]
          .filter((entry) => entry.contestId === contestId && entry.squadId === squadId)
          .sort((left, right) => left.entryNumber - right.entryNumber)
          .map((entry) => entry.id),
      findBySquadAndContests: async (squadId, contestIds) =>
        [...this.entries.values()]
          .filter((entry) => entry.squadId === squadId && contestIds.includes(entry.contestId))
          .sort((left, right) => left.contestId.localeCompare(right.contestId) || left.entryNumber - right.entryNumber),
      countAllOfContest: async (contestId) => [...this.entries.values()].filter((entry) => entry.contestId === contestId).length,
      countNeverSubmitted: async (contestId) =>
        [...this.entries.values()].filter((entry) => entry.contestId === contestId && !entry.slots.some((slot) => slot.status === 'SUBMITTED')).length,
      countByContests: async (contestIds) => new Map(contestIds.map((contestId) => [contestId, [...this.entries.values()].filter((entry) => entry.contestId === contestId).length])),
      // A lock: one process has no other writer to wait for.
      lockLeagueAndEnteredTeams: async () => true,
      create: async (input, limits) => {
        // The adapter answers squadGone for a team deleted before it took the team's row (#3532).
        if (!this.squads.has(input.squadId)) return { status: 'squadGone' };
        // The adapter refuses an entry once the contest is drawn, or holds its plan's entries.
        if (this.contests.get(input.contestId)?.drawnAt !== undefined) return { status: 'contestDrawn' };
        // The cap comes from the contest's highest expansion, read under the contest's lock (#980).
        const bands = this.contestExpansions.get(input.contestId) ?? [];
        const entriesPerContest = limits.entriesPerContest(bands.length > 0 ? Math.max(...bands) : null);
        // The team's own entries, as the adapter reads them under the contest's lock.
        const own = [...this.entries.values()].filter((entry) => entry.contestId === input.contestId && entry.squadId === input.squadId);
        // The adapter's own rule, on the counts it reads under the lock.
        const allEntryCount = [...this.entries.values()].filter((entry) => entry.contestId === input.contestId).length;
        const refusal = contestEntryRefusal({ entriesOpen: true, hasTeam: true, teamEntryCount: own.length, maxEntriesPerSquad: limits.entriesPerSquad, allEntryCount, entriesPerContest });
        if (refusal === ContestEntryRefusal.TEAM_ENTRIES_USED && limits.entriesPerSquad !== null) return { status: 'squadLimitReached', entriesPerSquad: limits.entriesPerSquad };
        if (refusal === ContestEntryRefusal.CONTEST_FULL && entriesPerContest !== null) return { status: 'contestFull', entriesPerContest };
        const entryNumber = own.reduce((highest, entry) => Math.max(highest, entry.entryNumber), 0) + 1;
        // The adapter's unique key: one name per team's entries in a contest, case ignored (#3151).
        if (this.entryNameTaken(input.contestId, input.squadId, input.nameOf(entryNumber), null)) throw await takenKeyError(UniqueKey.CONTEST_ENTRY_NAME);
        const now = this.tick();
        const { contestSeasonSlotIds, tiebreakerValue, nameOf, ...fields } = input;
        const entry: ContestEntry = {
          ...fields,
          entryNumber,
          name: nameOf(entryNumber),
          // The adapter gives a new entry a DRAFT row on each slot it is given, the tiebreaker on each.
          slots: contestSeasonSlotIds.map((contestSeasonSlotId) => ({
            contestSeasonSlotId,
            status: 'DRAFT' as const,
            ...(tiebreakerValue !== undefined && tiebreakerValue !== null && { tiebreakerValue }),
          })),
          id: this.nextId('entry'),
          createdAt: now,
          updatedAt: now,
        };
        this.entries.set(entry.id, entry);
        return { status: 'created', entry };
      },
      edit: async (id, updates) => {
        const existing = this.entries.get(id);
        if (!existing) throw new Error(`Record to update not found: entry ${id}`);
        if (updates.name !== undefined && this.entryNameTaken(existing.contestId, existing.squadId, updates.name, id)) throw await takenKeyError(UniqueKey.CONTEST_ENTRY_NAME);
        const { tiebreakerValue, ...fields } = updates;
        // The adapter writes a tiebreaker onto the entry's slot rows (a roster entry has one).
        const slots = tiebreakerValue === undefined
          ? existing.slots
          : existing.slots.map((slot) => ({ ...slot, tiebreakerValue }));
        const updated = { ...existing, ...fields, slots, updatedAt: this.tick() };
        this.entries.set(id, updated);
        return updated;
      },
      delete: async (id) => {
        const contestId = this.entries.get(id)?.contestId;
        if (contestId !== undefined && this.contests.get(contestId)?.drawnAt !== undefined) return { status: 'contestDrawn' };
        // The adapter deletes an entry's picks with it.
        for (const [pickId, pick] of this.picks) {
          if (pick.entryId === id) this.picks.delete(pickId);
        }
        this.entries.delete(id);
        return { status: 'deleted' };
      },
    };
  }

  /** The stored picks as `RosterPicks` answers them, each kept with who it is, and their counts. */
  rosterPickReads(): RosterPickReads & Pick<ContestEntryPickRepository, 'countByEntriesInEvent'> {
    const ordered = () => [...this.picks.values()].sort((left, right) =>
      left.pickedAt.getTime() - right.pickedAt.getTime() || left.id.localeCompare(right.id));
    const inEvent = async (entryIds: readonly string[], sportEventId: string, pool: RosterPickPool) => {
      if (pool === RosterPickPool.SEASON_TEAMS) return unexercised('RosterPicks.findByEntriesInEvent season-teams')();
      return ordered().filter((pick) => entryIds.includes(pick.entryId) && pick.sportEventId === sportEventId);
    };
    return {
      findByEntriesAndEvents: unexercised('RosterPicks.findByEntriesAndEvents'),
      findByEntriesWithParticipant: async (entryIds) => ordered().filter((pick) => entryIds.includes(pick.entryId)),
      findByEntriesInEvent: inEvent,
      findInRoom: inEvent,
      countByEntriesInEvent: async (entryIds, sportEventId, pool) => {
        if (pool === RosterPickPool.SEASON_TEAMS) return unexercised('ContestEntryPickRepository.countByEntriesInEvent season-teams')();
        const counts = new Map<string, number>();
        for (const pick of this.picks.values()) {
          if (entryIds.includes(pick.entryId) && pick.sportEventId === sportEventId) {
            counts.set(pick.entryId, (counts.get(pick.entryId) ?? 0) + 1);
          }
        }
        return counts;
      },
    };
  }

  membershipRepo(): LeagueMembershipRepository {
    return {
      findByLeague: unexercised('LeagueMembershipRepository.findByLeague'),
      findByLeagueAndUsers: unexercised('LeagueMembershipRepository.findByLeagueAndUsers'),
      findCommissioners: unexercised('LeagueMembershipRepository.findCommissioners'),
      findCommissionerNames: unexercised('LeagueMembershipRepository.findCommissionerNames'),
      findCommissionersOfLeagues: unexercised('LeagueMembershipRepository.findCommissionersOfLeagues'),
      findLeaguesOfActiveMembers: unexercised('LeagueMembershipRepository.findLeaguesOfActiveMembers'),
      countOfUser: unexercised('LeagueMembershipRepository.countOfUser'),
      // One request at a time here: there is no other writer to wait for.
      lockLeague: async () => undefined,
      findByUser: unexercised('LeagueMembershipRepository.findByUser'),
      countActiveByLeagues: async () => new Map(),
      findMembersJoinedBetween: unexercised('LeagueMembershipRepository.findMembersJoinedBetween'),
      findLeagueMembersJoinedBetween: unexercised('LeagueMembershipRepository.findLeagueMembersJoinedBetween'),
      countMemberJoinsBefore: unexercised('LeagueMembershipRepository.countMemberJoinsBefore'),
      findByLeagueAndUser: async (leagueId, userId) =>
        [...this.memberships.values()].find((row) =>
          row.leagueId === leagueId && row.userId === userId) ?? null,
      create: async (input) => this.addMember(input.leagueId, input.userId, input),
      changeRole: async ({ id }, role) => this.memberships.get(id)?.status === LeagueMembershipStatus.ACTIVE
        ? this.patchMembership(id, { role })
        : null,
      rejoinAsMember: async ({ id }, joinedAt) => this.memberships.get(id)?.status === LeagueMembershipStatus.INACTIVE
        ? this.patchMembership(id, { role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE, joinedAt })
        : null,
      inactivate: async ({ id }) => this.memberships.get(id)?.status === LeagueMembershipStatus.ACTIVE
        ? this.patchMembership(id, { status: LeagueMembershipStatus.INACTIVE })
        : null,
    };
  }

  squadRepo(): SquadRepository {
    return {
      findById: async (id) => this.squads.get(id) ?? null,
      findByIds: unexercised('SquadRepository.findByIds'),
      findNames: async (ids) => new Map([...this.squads.values()].filter((squad) => ids.includes(squad.id)).map((squad) => [squad.id, squad.name])),
      findActiveNames: unexercised('SquadRepository.findActiveNames'),
      findAllOfLeague: unexercised('SquadRepository.findAllOfLeague'),
      findNameWithOwners: async (id) => {
        const squad = this.squads.get(id);
        return squad === undefined ? null : { name: squad.name, owners: await this.squadMembershipRepo().findBySquad(id) };
      },
      findWithSeatsById: unexercised('SquadRepository.findWithSeatsById'),
      findAllWithSeatsOfLeague: unexercised('SquadRepository.findAllWithSeatsOfLeague'),
      countCreatedBy: unexercised('SquadRepository.countCreatedBy'),
      countActiveByLeague: async (leagueId) =>
        [...this.squads.values()].filter((squad) => squad.leagueId === leagueId && squad.status === SquadStatus.ACTIVE).length,
      create: async (input) => this.addSquad(input.leagueId, input.name, input),
      editDetails: async (id, details) => this.patchSquad(id, details),
      activate: unexercised('SquadRepository.activate'),
      inactivateIfOwnerless: unexercised('SquadRepository.inactivateIfOwnerless'),
      holdForDelete: unexercised('SquadRepository.holdForDelete'),
      deleteHeld: unexercised('SquadRepository.deleteHeld'),
      lockAllOfLeagueForDelete: unexercised('SquadRepository.lockAllOfLeagueForDelete'),
      deleteAllOfLeague: unexercised('SquadRepository.deleteAllOfLeague'),
    };
  }

  squadMembershipRepo(): SquadMembershipRepository {
    const active = (row: SquadMembership) => row.status === SquadMembershipStatus.ACTIVE;
    const activeOf = (squadIds: readonly string[]) => [...this.squadMemberships.values()].filter((row) => squadIds.includes(row.squadId) && active(row))
      .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime() || compareIds(left.id, right.id));
    return {
      findBySquad: async (squadId) => activeOf([squadId]),
      countOfUser: unexercised('SquadMembershipRepository.countOfUser'),
      findBySquads: async (squadIds) => activeOf(squadIds),
      findBySquadAndUser: async (squadId, userId) =>
        [...this.squadMemberships.values()].find((row) => row.squadId === squadId && row.userId === userId) ?? null,
      // The adapter prefers the ACTIVE row when a user has several in a league.
      findByLeagueAndUser: async (leagueId, userId) => {
        const rows = [...this.squadMemberships.values()].filter((row) =>
          row.leagueId === leagueId && row.userId === userId);
        return rows.find((row) => row.status === SquadMembershipStatus.ACTIVE) ?? rows.at(0) ?? null;
      },
      findByLeagueAndUserWithSquadName: unexercised('SquadMembershipRepository.findByLeagueAndUserWithSquadName'),
      findByLeagueUsersWithSquadName: unexercised('SquadMembershipRepository.findByLeagueUsersWithSquadName'),
      // The adapter's seat writers: each answers the status of the team the seat is on afterwards.
      create: async (input) => ({ seat: this.addSquadMember(input.squadId, input.userId, input), squadStatus: this.squadStatusOf(input.squadId) ?? SquadStatus.ACTIVE }),
      reactivate: async (seat, joinedAt) => ({
        seat: this.squadMemberships.get(seat.id)?.status === SquadMembershipStatus.INACTIVE && this.squadMemberships.get(seat.id)?.squadId === seat.squadId
          ? this.patchSquadMembership(seat.id, { status: SquadMembershipStatus.ACTIVE, joinedAt })
          : null,
        squadStatus: this.squadStatusOf(seat.squadId),
      }),
      reseat: async (seat, squadId, joinedAt) => ({
        seat: this.squadMemberships.get(seat.id)?.status === SquadMembershipStatus.INACTIVE
          ? this.patchSquadMembership(seat.id, { squadId, status: SquadMembershipStatus.ACTIVE, joinedAt })
          : null,
        squadStatus: this.squadStatusOf(squadId),
      }),
      inactivate: async (seat) => ({
        seat: this.squadMemberships.get(seat.id)?.status === SquadMembershipStatus.ACTIVE && this.squadMemberships.get(seat.id)?.squadId === seat.squadId
          ? this.patchSquadMembership(seat.id, { status: SquadMembershipStatus.INACTIVE })
          : null,
        squadStatus: this.squadStatusOf(seat.squadId),
      }),
    };
  }

  leagueRepo(): LeagueRepository {
    return fakeLeagueRepo({
      findById: async (id) => this.leagues.get(id) ?? null,
      findByIds: async (ids) => ids.flatMap((id) => this.leagues.get(id) ?? []),
      findPage: async (afterLeagueId, limit) => [...this.leagues.values()]
        .filter((league) => afterLeagueId === null || league.id > afterLeagueId)
        .sort((left, right) => (left.id < right.id ? -1 : 1))
        .slice(0, limit),
    });
  }

  /** The people holding an ACTIVE membership in the league that `isAsked` wants, by name. */
  private membersByName(leagueId: string, isAsked: (member: { user: User; role: LeagueRole }) => boolean): User[] {
    return [...this.memberships.values()]
      .filter((membership) => membership.leagueId === leagueId && membership.status === LeagueMembershipStatus.ACTIVE)
      .flatMap(({ userId, role }) => {
        const user = this.users.get(userId);
        return user !== undefined && isAsked({ user, role }) ? [user] : [];
      })
      .sort((left, right) => left.lastName.localeCompare(right.lastName) || left.firstName.localeCompare(right.firstName));
  }

  userRepo(): UserRepository {
    return fakeUserRepo({
      findById: async (id) => this.users.get(id) ?? null,
      findByIds: async (ids) => [...this.users.values()].filter((user) => ids.includes(user.id)),
      // ACTIVE memberships only, as the port says.
      findActiveByLeague: async (leagueId) => this.membersByName(leagueId, () => true),
      findActiveCommissioners: async (leagueId) => this.membersByName(leagueId, ({ user, role }) => role === LeagueRole.COMMISSIONER && isActiveAccount(user)),
      findActiveCommissionersAnd: async (leagueId, userIds) =>
        this.membersByName(leagueId, ({ user, role }) => (role === LeagueRole.COMMISSIONER || userIds.includes(user.id)) && isActiveAccount(user)),
      findActiveMembersAmong: async (leagueId, userIds) => this.membersByName(leagueId, ({ user }) => userIds.includes(user.id) && isActiveAccount(user)),
    });
  }

  /** Every sport league, named by its id and keeping its calendar in UTC: the emails about an event name its sport league. */
  sportLeagueRepo(): Pick<SportLeagueRepository, 'findNames'> {
    return { findNames: async (ids) => new Map(ids.map((id) => [id, this.sportLeagueNameOf(id)])) };
  }

  private sportLeagueNameOf(id: string): string {
    return this.sportLeagueNames.get(id) ?? id;
  }

  /** The events that pass, by start date as the database orders them. */
  private eventsWhere(passes: (event: WholeSportEvent) => boolean): WholeSportEvent[] {
    return [...this.sportEvents.values()].filter(passes).sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  }

  sportEventRepo(): SportEventRepository {
    return fakeSportEventRepo({
      ...sportEventReadsOf(() => [...this.sportEvents.values()], undefined, (sportLeagueId) => this.sportLeagueNameOf(sportLeagueId)),
      findPlayerSetDue: unexercised('SportEventRepository.findPlayerSetDue'),
      findDraftsWithSlotStartingWithin: async (after, by) => this.eventsWhere((event) => event.status === SportEventStatus.DRAFT
        && this.hasSlotStillToStartWithin(event.id, { after, by })).map((event) => ({ ...event, timeZone: 'UTC', sportLeagueName: this.sportLeagueNameOf(event.sportLeagueId) })),
      findPreviousEditionIds: async (id) => previousEditionIdsAmong([...this.sportEvents.values()], id),
      findSlots: async (ids) => new Map(ids.map((id) => [id, this.seasonSlotsOf(id)])),
      countParticipants: async (ids) =>
        new Map(ids.map((id) => [id, this.fieldSizes.get(id) ?? 0])),
      // Guarded by the move's `from`, as the adapter is.
      moveStatus: async (ids, move) => {
        const moved = ids.flatMap((id) => {
          const existing = this.sportEvents.get(id);
          if (!existing || !(move.from as readonly string[]).includes(existing.status)) return [];
          this.sportEvents.set(id, { ...existing, status: move.to, ...(move.endDate && { endDate: move.endDate }) });
          return [id];
        });
        if (moved.length > 0) this.backgroundJobs.push(...(move.jobs ?? []));
        return moved;
      },
    });
  }

  /** The guarded status write `transitionStatuses` makes, and the jobs it writes with the contests it moved. */
  private transitionContests(ids: readonly string[], transition: ContestStatusMoveWrite): string[] {
    const moved = ids.filter((id) => this.transitionContest(id, transition));
    if (moved.length > 0) this.backgroundJobs.push(...(transition.jobs?.(moved) ?? []));
    return moved;
  }

  /** Whether one contest moved. */
  private transitionContest(id: string, transition: ContestStatusMoveWrite): boolean {
    const existing = this.contests.get(id);
    if (!existing || !(transition.from as readonly ContestStatus[]).includes(existing.status)) return false;
    this.contests.set(id, {
      ...existing,
      status: transition.to,
      ...(transition.openedAt && { openedAt: transition.openedAt }),
      ...(transition.endsAt && { endsAt: transition.endsAt }),
      ...(transition.endedEarlyOnContestSeasonSlotId !== undefined && { coveredSlots: markSlotsAfterEnd(existing.coveredSlots, transition.endedEarlyOnContestSeasonSlotId) }),
    });
    if (transition.nextReminderAt) this.reminderChecks.set(id, transition.nextReminderAt);
    return true;
  }

  /** Raises a Season slot's results revision by one, as a correction to its settled results does (#4553). */
  raiseResultsRevision(seasonSlotId: string): number {
    const raised = (this.resultsRevisions.get(seasonSlotId) ?? 0) + 1;
    this.resultsRevisions.set(seasonSlotId, raised);
    return raised;
  }

  standingRepo(): ContestEntryStandingRepository {
    return {
      findByContest: async (contestId) =>
        [...this.standings.values()].filter((row) => row.contestId === contestId).sort(bestFirst),
      countFinishedPlacesOfSquad: unexercised('ContestEntryStandingRepository.countFinishedPlacesOfSquad'),
      findOfEntry: unexercised('ContestEntryStandingRepository.findOfEntry'),
      findPlacesOfEntries: async (entryIds) => [...this.standings.values()]
        .filter((row) => entryIds.includes(row.contestEntryId))
        .flatMap(({ position }) => position ?? [])
        .sort((left, right) => left - right),
      findSettledChampionOfEntry: unexercised('ContestEntryStandingRepository.findSettledChampionOfEntry'),
      findSettledSurvivorSeasonOfEntry: unexercised('ContestEntryStandingRepository.findSettledSurvivorSeasonOfEntry'),
      findSettledSurvivorStandings: async (contestId) => [...this.standings.values()]
        .filter((row) => row.contestId === contestId)
        .sort((left, right) => compareIds(left.contestEntryId, right.contestEntryId))
        .flatMap(({ contestEntryId, position, displayPosition }) => {
          const season = this.survivorSeasons.get(contestEntryId);
          return season ? [{ contestEntryId, position, displayPosition, ...season }] : [];
        }),
      findWinnersByContests: async (contestIds) => [...this.standings.values()]
        .filter((row) => contestIds.includes(row.contestId) && row.position === 1)
        .flatMap((row) => {
          const entry = this.entries.get(row.contestEntryId);
          return entry ? [{ contestId: row.contestId, entryName: entry.name, entryNumber: entry.entryNumber }] : [];
        })
        .sort((left, right) => left.contestId.localeCompare(right.contestId)
          || left.entryNumber - right.entryNumber
          || left.entryName.localeCompare(right.entryName))
        .map(({ contestId, entryName }) => ({ contestId, entryName })),
      // Each saved champion pick with what settlement saved on the pick row itself.
      findSettledChampions: async (contestId) => [...this.gamePredictions.values()]
        .filter((pick) => this.standings.get(pick.contestEntryId)?.contestId === contestId && this.bracketSeasons.get(pick.contestEntryId)?.championPredictionId === pick.id)
        .sort((left, right) => compareIds(left.contestEntryId, right.contestEntryId))
        .flatMap(({ contestEntryId, settled }) => (settled === null ? [] : [{ contestEntryId, sportEventParticipantId: settled.sportEventParticipantId, result: settled.result }])),
      // One per entry, keeping an entry's row id, as the adapter's update in place.
      upsertMany: async (contestId, writes) => {
        // The contest's champion rows are replaced whole with its standings, by none when no write names one.
        for (const entryId of this.bracketSeasons.keys()) if (this.standings.get(entryId)?.contestId === contestId) this.bracketSeasons.delete(entryId);
        for (const { survivor, bracket, ...write } of writes) {
          this.standings.set(write.contestEntryId, { id: this.standings.get(write.contestEntryId)?.id ?? this.nextId('standing'), ...write });
          if (survivor === null) this.survivorSeasons.delete(write.contestEntryId);
          else this.survivorSeasons.set(write.contestEntryId, survivor);
          if (bracket !== null) this.bracketSeasons.set(write.contestEntryId, bracket);
        }
      },
    };
  }

  /** Each saved pick result of an entry in a covered slot, of the pool asked for, by pick id. */
  private settledRosterPicks(contestEntryId: string, contestSeasonSlotId: string, pool: RosterPickPool): SettledSlotPick[] {
    const saved = this.rosterPicks.get(`${contestEntryId}:${contestSeasonSlotId}`);
    return saved?.pool === pool ? saved.picks.map((pick) => ({ contestSeasonSlotId, ...pick })).sort((left, right) => compareIds(left.pickId, right.pickId)) : [];
  }

  slotStandingRepo(): ContestEntrySlotStandingRepository {
    return {
      findByContest: async (contestId) =>
        [...this.slotStandings.values()].filter((row) => row.contestId === contestId)
          .sort((left, right) => compareIds(left.contestSeasonSlotId, right.contestSeasonSlotId) || bestFirst(left, right)),
      findByContests: async (contestIds) =>
        [...this.slotStandings.values()].filter((row) => contestIds.includes(row.contestId))
          .sort((left, right) => compareIds(left.contestId, right.contestId) || compareIds(left.contestSeasonSlotId, right.contestSeasonSlotId) || bestFirst(left, right)),
      findOfContestInSlots: async (contestId, contestSeasonSlotIds) =>
        [...this.slotStandings.values()].filter((row) => row.contestId === contestId && contestSeasonSlotIds.includes(row.contestSeasonSlotId))
          .sort((left, right) => compareIds(left.contestSeasonSlotId, right.contestSeasonSlotId) || bestFirst(left, right)),
      sumByEntryOfContest: async (contestId, contestSeasonSlotIds) => sumSlotStandingsByEntry([...this.slotStandings.values()].filter((row) => row.contestId === contestId && contestSeasonSlotIds.includes(row.contestSeasonSlotId))),
      findSlotsSettled: async (slots) => new Set([...this.slotStandings.values()]
        .filter((row) => slots.some((slot) => slot.contestId === row.contestId && slot.contestSeasonSlotId === row.contestSeasonSlotId))
        .map((row) => row.contestSeasonSlotId)),
      findSettledGameSlots: async (contestIds) => [...this.contests.values()].filter((contest) => contestIds.includes(contest.id))
        .flatMap((contest) => contest.coveredSlots.flatMap(({ contestSeasonSlotId }) => {
          const settled = this.settledSlots.get(contestSeasonSlotId);
          return settled === undefined || settled.countedGameCount === null ? [] : [{ contestId: contest.id, contestSeasonSlotId, tiebreakerActual: settled.tiebreakerActual, countedGameCount: settled.countedGameCount }];
        }))
        .sort((left, right) => compareIds(left.contestSeasonSlotId, right.contestSeasonSlotId)),
      findSettledSurvivorWeeks: async (contestEntryIds) => [...this.slotStandings.entries()].filter(([, row]) => contestEntryIds.includes(row.contestEntryId))
        .sort(([, left], [, right]) => compareIds(left.contestEntryId, right.contestEntryId) || compareIds(left.contestSeasonSlotId, right.contestSeasonSlotId))
        .flatMap(([key, { contestEntryId, contestSeasonSlotId }]) => {
          const week = this.survivorWeeks.get(key);
          return week === undefined ? [] : [{ contestEntryId, contestSeasonSlotId, outcome: week.outcome, cause: week.cause }];
        }),
      findOfEntryInSlot: unexercised('ContestEntrySlotStandingRepository.findOfEntryInSlot'),
      findSettledSurvivorOutcomeOfEntry: async (contestEntryId, contestSeasonSlotId) => {
        const row = [...this.slotStandings.entries()].find(([, held]) => held.contestEntryId === contestEntryId && held.contestSeasonSlotId === contestSeasonSlotId);
        return (row && this.survivorWeeks.get(row[0])?.outcome) ?? null;
      },
      findSettledPicksOfEntry: async (contestEntryId, contestSeasonSlotId) => this.settledRosterPicks(contestEntryId, contestSeasonSlotId, RosterPickPool.EVENT_FIELD),
      findSettledSeasonTeamPicksOfEntry: async (contestEntryId, contestSeasonSlotId) => this.settledRosterPicks(contestEntryId, contestSeasonSlotId, RosterPickPool.SEASON_TEAMS),
      findSlotRevisions: async (contestId) => (this.contests.get(contestId)?.coveredSlots ?? [])
        .map(({ contestSeasonSlotId, seasonSlotId }) => ({
          contestSeasonSlotId,
          seasonSlotId,
          resultsRevision: this.resultsRevisions.get(seasonSlotId) ?? 0,
          settledResultsRevision: this.settledRevisions.get(contestSeasonSlotId) ?? null,
          statusSetByHand: this.slotsSetByHand.has(seasonSlotId),
        }))
        .sort((left, right) => compareIds(left.contestSeasonSlotId, right.contestSeasonSlotId)),
      saveSettledRevisions: async (contestId, slots) => {
        const own = new Set((this.contests.get(contestId)?.coveredSlots ?? []).map((slot) => slot.contestSeasonSlotId));
        for (const { contestSeasonSlotId, resultsRevision } of slots) if (own.has(contestSeasonSlotId)) this.settledRevisions.set(contestSeasonSlotId, resultsRevision);
      },
      saveSettledSlots: async (contestId, slots) => {
        for (const { contestSeasonSlotId, ...values } of slots) this.settledSlots.set(contestSeasonSlotId, values);
        const contest = this.contests.get(contestId);
        if (contest !== undefined) this.contests.set(contestId, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, gamesSettled: (this.settledSlots.get(slot.contestSeasonSlotId)?.countedGameCount ?? null) !== null })) });
      },
      upsertMany: async (contestId, contestSeasonSlotIds, writes) => {
        const slots = new Set(contestSeasonSlotIds);
        const outside = writes.find((write) => !slots.has(write.contestSeasonSlotId));
        if (outside !== undefined) throw new Error(`A slot standing of slot ${outside.contestSeasonSlotId} was written, but that slot is not one being replaced`);
        const written = new Set(writes.map((write) => `${write.contestEntryId}:${write.contestSeasonSlotId}`));
        for (const [key, row] of this.slotStandings) {
          if (row.contestId === contestId && slots.has(row.contestSeasonSlotId) && !written.has(key)) {
            this.slotStandings.delete(key);
            this.survivorWeeks.delete(key);
            this.rosterPicks.delete(key);
          }
        }
        for (const { survivor, rosterPicks, ...write } of writes) {
          const key = `${write.contestEntryId}:${write.contestSeasonSlotId}`;
          this.slotStandings.set(key, { id: this.slotStandings.get(key)?.id ?? this.nextId('slot-standing'), ...write });
          if (survivor === null) this.survivorWeeks.delete(key);
          else this.survivorWeeks.set(key, survivor);
          if (rosterPicks === null) this.rosterPicks.delete(key);
          else this.rosterPicks.set(key, rosterPicks);
        }
      },
    };
  }

  /** The real plan entitlements service over this world's leagues and `planConfig`. */
  planEntitlements(): PlanEntitlementsService {
    return planEntitlementsOver(this.leagueRepo(), () => this.planConfig);
  }

  /**
   * Everything ContestService needs, wired to this world. The world keeps no games, so a test of
   * game picks passes `predictions`, `gamePicks` and `gameReaders()` from an `InMemoryGamePicks` over it. The
   * standings are the world's own whole ports, so the settlement service is built from this too (its entry reads with them).
   */
  contestServiceDeps(overrides: Partial<ContestServiceDeps & SettlementStandings> = {}): ContestServiceDeps & SettlementStandings {
    return {
      now: () => new Date(),
      contestTypeDefinitions,
      contests: this.contestRepo(),
      // The world keeps no Game player scores (#2030).
      compositeTotals: { findCompositeTotals: async () => [] },
      // The world keeps no FIELD Games, so no round of its events is called off (#3359).
      fieldGames: { findFieldRounds: async () => [] },
      configurations: this.configurationRepo(),
      entries: this.entryRepo(),
      entriesWithSquads: this.entriesWithSquads(),
      picks: this.rosterPickReads(),
      predictions: { findByEntriesAndEvent: async () => [] },
      gamePicks: { findByEntriesAndEvents: async () => [], findInSeasonSlots: async () => [] },
      seats: NO_BRACKET_SEATS,
      polls: NO_POLLS,
      expansions: {
        findHighestBands: async (contestIds) => new Map(contestIds.flatMap((contestId) => {
          const bands = this.contestExpansions.get(contestId) ?? [];
          return bands.length > 0 ? [[contestId, Math.max(...bands)] as const] : [];
        })),
      },
      participants: { findByIds: async () => [] },
      fieldRows: { findByIds: async () => [] },
      ...noGames(),
      // The boards a task keeps (#3114). No late board is sent: see `findLeaderboardInputVersions`.
      leaderboardStore: new InMemoryLeaderboardStore<ComputedLeaderboard>(TEST_TUNING.cache.board.maxBoards),
      settledBoardParts: new SettledBoardParts(TEST_TUNING.cache.board.maxBoards),
      leaderboardCacheMaxStaleMs: 0,
      // Keeps no status check past its read, so a test sees each write at once.
      contestStatusCache: new ReadCache(0),
      standings: this.standingRepo(),
      slotStandings: this.slotStandingRepo(),
      // Scripted: what the test said its events have played, whichever events are asked.
      slotPlays: { findOfEvents: async () => [...this.slotPlays.values()] },
      memberships: this.membershipRepo(),
      squads: this.squadRepo(),
      squadMemberships: this.squadMembershipRepo(),
      leagues: this.leagueRepo(),
      users: this.userRepo(),
      sportEvents: this.sportEventRepo(),
      eventField: fieldReads(async () => []),
      tiers: { countTiersOfSet: async () => 0, countTiersOfSets: async (asks) => asks.map(() => 0), tierSetSlots: async () => new Map(), pickValuesForSportEvents: async () => new Map() },
      planEntitlements: this.planEntitlements(),
      ...overrides,
    };
  }
}

/** Postgres orders uuids bytewise, which for lower-case hex text is plain character order. */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** As the adapter's `createdAt desc`. */
function newestFirst(left: Contest, right: Contest): number {
  return right.createdAt.getTime() - left.createdAt.getTime();
}

/** As the adapter's `createdAt, id`. */
function oldestFirst(left: Contest, right: Contest): number {
  return left.createdAt.getTime() - right.createdAt.getTime() || compareIds(left.id, right.id);
}

/** As the adapters' `position asc nulls last, contestEntryId`. */
function bestFirst(left: { position: number | null; contestEntryId: string }, right: { position: number | null; contestEntryId: string }): number {
  return (left.position ?? Number.POSITIVE_INFINITY) - (right.position ?? Number.POSITIVE_INFINITY) || compareIds(left.contestEntryId, right.contestEntryId);
}
