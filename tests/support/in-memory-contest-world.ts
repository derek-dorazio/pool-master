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
import { NO_BRACKET_SEATS } from './no-bracket-seats';
import { NO_POLLS } from './poll-ranks';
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
  ContestEntryWithSquad,
  ContestRepository,
  ContestYearFull,
  ContestYearLimits,
  ContestStatusTransition,
  LeagueMembershipRepository,
  LeagueRepository,
  SportEventRepository,
  SportLeagueRepository,
  SquadMembershipRepository,
  SquadDetails,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  BackgroundJobRequest,
  Contest,
  ContestConfiguration,
  ContestEntry,
  League,
  LeagueMembership,
  SportEvent,
  SportLeague,
  SportLeagueSeasonSlot,
  Squad,
  SquadMembership,
  User,
} from '@poolmaster/shared/domain';
import {
  entrySlotIdsOf,
  hasSportEventStarted,
  isOverSportLeagueCap,
  ContestEntryStatus,
  ContestStatus,
  LeagueMembershipStatus,
  LeagueRole,
  SeasonSlotStatus,
  ContestType,
  Sport,
  SportEventStatus,
  SquadMembershipStatus,
  TeamIconKey, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { ContestServiceDeps, StoredLeaderboard } from '../../packages/core-api/src/modules/contests/service';
import type { SetTier } from '../../packages/core-api/src/modules/events/sport-event-tier-service';
import { buildCoveredSlot, buildLeague, buildUser } from '../factories';
import {
  fakeLeagueRepo,
  fakeSportEventRepo,
  fakeUserRepo,
} from './repo-fakes';
import { CORRECT_PICK_SCORING, PICK_EM_SCORING, TEST_SCORING } from './scoring-fixtures';
import type { PlanConfig } from '@poolmaster/shared/dto';
import type { PlanEntitlementsService } from '../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../packages/core-api/src/modules/plans/plan-settings';
import { contestCutoff, ContestCutoffKind, cutoffTiming } from '../../packages/core-api/src/modules/contests/entry-window';
import { planEntitlementsOver } from './plan-entitlements';
import { fieldReads } from './field-reads';
import { InMemoryLeaderboardSnapshots } from './in-memory-leaderboard-snapshots';
import { sportRowKeys } from './sport-rows';
import { entrySlotOfEventInFixture } from './contest-rows';
import { previousEditionIdsAmong } from './sport-event-rows';

/** The status an event's slots stand at when it is seeded at a status: what bubbling would have left them at. */
const SEASON_SLOT_STATUS_OF_EVENT: Record<SportEventStatus, SeasonSlotStatus> = {
  [SportEventStatus.DRAFT]: SeasonSlotStatus.SCHEDULED,
  [SportEventStatus.SCHEDULED]: SeasonSlotStatus.SCHEDULED,
  [SportEventStatus.IN_PROGRESS]: SeasonSlotStatus.IN_PROGRESS,
  [SportEventStatus.COMPLETED]: SeasonSlotStatus.COMPLETED,
  [SportEventStatus.CANCELLED]: SeasonSlotStatus.CANCELLED,
};

/** Thrown where Postgres would reject the write with a unique-constraint violation (P2002). */

/** The scoring a configuration of these rules holds when a test gives none. */
const SCORING_BY_RULES: Partial<Record<ContestType, ContestConfiguration['scoring']>> = {
  [ContestType.PICK_EM]: PICK_EM_SCORING,
  [ContestType.SURVIVOR]: CORRECT_PICK_SCORING,
};
export class UniqueConstraintViolation extends Error {
  constructor(constraint: string) {
    super(`Unique constraint failed: ${constraint}`);
    this.name = 'UniqueConstraintViolation';
  }
}

const T0 = new Date('2026-04-01T12:00:00Z');

export class InMemoryContestWorld {
  readonly contests = new Map<string, Contest>();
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
  /** Settled contest standings, one per entry. */
  readonly standings = new Map<string, ContestEntryStandingResult>();
  /** Each contest's stored leaderboards (#1435). */
  readonly leaderboardSnapshots = new InMemoryLeaderboardSnapshots<StoredLeaderboard>(
    (sportEventId) => [...this.contests.values()].filter((contest) => contest.sportEventIds.includes(sportEventId)).map((contest) => contest.id),
  );
  /** The contests each read asked to have their stale stored boards rebuilt (#1788), one list per ask. */
  readonly leaderboardRebuildsAsked: string[][] = [];
  readonly leagues = new Map<string, League>();
  readonly users = new Map<string, User>();
  readonly memberships = new Map<string, LeagueMembership>();
  readonly squads = new Map<string, Squad>();
  readonly squadMemberships = new Map<string, SquadMembership>();
  /** Loaded field size per sport event — what `countParticipants` answers. */
  readonly fieldSizes = new Map<string, number>();
  readonly sportEvents = new Map<string, SportEvent>();
  /** The sport leagues switched off (#1812); every other is on. */
  readonly switchedOffSportLeagueIds = new Set<string>();
  /** Each event's Season slots, one per slot definition it plays (#2014): what a contest covers. */
  /** Each event's Season slots, with the status its games give them: an event seeded under way has its slots under way (#2013). */
  readonly seasonSlots = new Map<string, { sportEventId: string; slotDefinitionId: string; status: SeasonSlotStatus; startsAt?: Date }>();
  /** The event's tiers, per sport event — what `listTiers` answers. */
  readonly eventTiers = new Map<string, SetTier[]>();
  /** Each contest's expansion bands, in the order they were added (#980); the highest applies. */
  readonly contestExpansions = new Map<string, number[]>();
  /** The PLAN_CONFIG its leagues' plans read (#947): the shipped defaults until a test sets one. */
  planConfig: PlanConfig = PLAN_SETTINGS.defaults({});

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
      isActive: true,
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
    const contest: Contest = {
      id: this.nextId('contest'),
      leagueId,
      leagueIsActive: this.leagues.get(leagueId)?.isActive ?? true,
      name: 'Masters Pool',
      sportLeagueSeasonId: 'season-2026',
      championshipYear: 2026,
      status: ContestStatus.OPEN,
      contestType: ContestType.TIERED,
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
      ...coverage,
      // An override's events stand where its events have no slot in the world.
      sportEventIds: coverage.sportEventIds.length > 0 ? coverage.sportEventIds : (overrides.sportEventIds ?? []),
    };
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
      // A managed tiered configuration stores picks per tier, never a roster size (#479).
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
      maxEntriesPerSquad: null,
      // A configuration has no tiebreaker unless the test gives it one (#2018).
      tiebreaker: null,
      // A pick'em scores its correct picks straight up, a survivor its correct picks with no
      // settings, as their setups do (#2018); any other test scores golf unless it says.
      scoring: SCORING_BY_RULES[overrides.rules?.contestType ?? ContestType.TIERED] ?? TEST_SCORING,
      createdAt: T0,
      updatedAt: T0,
      ...overrides,
    };
    this.configurations.set(configuration.id, configuration);
    return configuration;
  }

  /** Seeds the contest's sport event with a loaded field. Only what the entry rules read matters. */
  addSportEvent(overrides: Partial<SportEvent> & { startDate: Date }): SportEvent {
    const event = {
      id: this.nextId('event'),
      name: 'The Masters',
      sport: Sport.GOLF,
      sportUrlSegment: sportRowKeys(overrides.sport ?? Sport.GOLF).urlSegment,
      status: SportEventStatus.SCHEDULED,
      createdAt: T0,
      updatedAt: T0,
      slotDefinitions: sportEventSlots(overrides.sport ?? Sport.GOLF),
      ...sportPlay(overrides.sport ?? Sport.GOLF),
      ...overrides,
    } as SportEvent;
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
    const started = startedAt === undefined ? {} : { startsAt: startedAt };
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
      isTestData: false,
    }) as SportLeagueSeasonSlot);
  }

  private isSportLeagueOn(sportLeagueId: string): boolean {
    return !this.switchedOffSportLeagueIds.has(sportLeagueId);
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
        status: SportEventParticipantStatus.ACTIVE,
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

  private withSquad(entry: ContestEntry): ContestEntryWithSquad {
    return { ...entry, squadName: this.squads.get(entry.squadId)?.name ?? '' };
  }

  private byEntryOrder(left: ContestEntry, right: ContestEntry): number {
    return left.entryNumber - right.entryNumber
      || left.createdAt.getTime() - right.createdAt.getTime();
  }

  /** The adapter's year check (#947): the league's contests of the championship year, their sports leagues. */
  private yearFull(leagueId: string, championshipYear: number, limits: ContestYearLimits): ContestYearFull | null {
    if (limits.sportLeaguesPerYear === null) return null;
    const used = this.sportLeagueIdsByYear(leagueId, championshipYear);
    return isOverSportLeagueCap(used, limits.sportLeaguesPerYear, limits.sportLeagueId)
      ? { status: 'sportsLeagueLimitReached', sportLeaguesPerYear: limits.sportLeaguesPerYear, sportLeagueCount: used.length }
      : null;
  }

  private sportLeagueIdsByYear(leagueId: string, championshipYear: number): string[] {
    return [...new Set([...this.contests.values()]
      .filter((contest) => contest.leagueId === leagueId && contest.championshipYear === championshipYear)
      .flatMap((contest) => contest.sportEventIds.flatMap((id) => this.sportEvents.get(id)?.sportLeagueId ?? [])))];
  }

  /** A draft past every cutoff, as the current contest list leaves it out (#1217). */
  private canNeverOpen(contest: Contest, now: Date): boolean {
    const events = contest.sportEventIds.flatMap((id) => this.sportEvents.get(id) ?? []);
    if (events.some((event) => event.status === SportEventStatus.COMPLETED || event.status === SportEventStatus.CANCELLED)) {
      return true;
    }
    const configuration = [...this.configurations.values()].find((row) => row.contestId === contest.id);
    const cutoff = contestCutoff(configuration?.rules, contest);
    return cutoff.kind === ContestCutoffKind.FIRST_COVERED_GAME && events.some((event) => hasSportEventStarted(cutoffTiming(cutoff, event, [], now), now));
  }


  /** The drafts `findDraftsStartingBy` reads, as the adapter reads them. */
  private draftsStartingBy({ startsAfter, startsBy, createdBy, eventStatuses }: Parameters<ContestRepository['findDraftsStartingBy']>[0]): Contest[] {
    return [...this.contests.values()].filter((contest) =>
      contest.status === ContestStatus.DRAFT && contest.createdAt <= createdBy
      && contest.coveredSlots.some((slot) => {
        if (!slot.isTestData) return slot.status !== SeasonSlotStatus.CANCELLED && slot.startsAt !== null && slot.startsAt > startsAfter && slot.startsAt <= startsBy;
        const event = this.sportEvents.get(slot.sportEventId ?? '');
        return event !== undefined && event.startDate <= startsBy && eventStatuses.includes(event.status);
      }));
  }
  contestRepo(): ContestRepository {
    return {
      findById: async (id) => this.contests.get(id) ?? null,
      findHeadById: async (id) => {
        const contest = this.contests.get(id);
        return contest ? { id: contest.id, leagueId: contest.leagueId, updatedAt: contest.updatedAt } : null;
      },
      findByIds: async (ids) => ids.flatMap((id) => this.contests.get(id) ?? []),
      findByLeague: async (leagueId, statuses) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId && statuses.includes(contest.status)),
      findCurrentByLeague: async (leagueId, now) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId
          && contest.status !== ContestStatus.COMPLETED
          && !(contest.status === ContestStatus.DRAFT && this.canNeverOpen(contest, now))),
      findFinishedByLeague: async (leagueId, year) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId
          && contest.status === ContestStatus.COMPLETED
          && contest.championshipYear === year),
      findFinishedYearsByLeague: async (leagueId) =>
        [...new Set([...this.contests.values()].flatMap((contest) =>
          contest.leagueId === leagueId && contest.status === ContestStatus.COMPLETED ? [contest.championshipYear] : []))]
          .sort((left, right) => right - left),
      findOpenByLeague: async (leagueId) =>
        [...this.contests.values()]
          .filter((contest) => contest.leagueId === leagueId && contest.status === ContestStatus.OPEN)
          .map(({ id, name }) => ({ id, name })),
      findSportLeagueIdsByYear: async (leagueId, championshipYear) => this.sportLeagueIdsByYear(leagueId, championshipYear),
      findSportLeagueIdsOfEveryYear: async (leagueId) => new Map([...new Set([...this.contests.values()]
        .filter((contest) => contest.leagueId === leagueId).map((contest) => contest.championshipYear))]
        .map((year) => [year, this.sportLeagueIdsByYear(leagueId, year)])),
      findBySportEvent: async (sportEventId, filter) =>
        [...this.contests.values()].filter((contest) =>
          contest.sportEventIds.includes(sportEventId)
          && (!filter?.statuses || filter.statuses.includes(contest.status))
          && (!filter?.excludeStatuses || !filter.excludeStatuses.includes(contest.status))),
      findSquaresOnGames: async (gameIds, filter) =>
        [...this.contests.values()].filter((contest) =>
          contest.squaresGame !== undefined && gameIds.includes(contest.squaresGame.sportEventRoundMatchGameId)
          && (!filter?.statuses || filter.statuses.includes(contest.status))
          && (!filter?.excludeStatuses || !filter.excludeStatuses.includes(contest.status))),
      findIdsCoveringSeasonSlot: async (seasonSlotId, filter) =>
        [...this.contests.values()].filter((contest) =>
          contest.coveredSlots.some((slot) => slot.seasonSlotId === seasonSlotId)
          && (!filter?.statuses || filter.statuses.includes(contest.status))
          && (!filter?.excludeStatuses || !filter.excludeStatuses.includes(contest.status))).map((contest) => contest.id),
      findBySportEvents: async (sportEventIds) =>
        [...this.contests.values()].filter((contest) => contest.sportEventIds.some((sportEventId) => sportEventIds.includes(sportEventId))),
      findLeagueContestsOnSportEvents: async (leagueId, sportEventIds) =>
        [...this.contests.values()].filter((contest) => contest.leagueId === leagueId && contest.sportEventIds.some((sportEventId) => sportEventIds.includes(sportEventId))),
      findDraftsStartingBy: async (query) => this.draftsStartingBy(query),
      findLeagueDraftsStartingBy: async (leagueId, query) => this.draftsStartingBy(query).filter((contest) => contest.leagueId === leagueId),
      findSweepstakesDueForDraw: async ({ startsAfter, startsBy, eventStatuses }) => [...this.contests.values()].filter((contest) =>
        contest.contestType === ContestType.RANDOM_DRAW && contest.status === ContestStatus.OPEN && contest.drawnAt === undefined
        && [...this.entries.values()].some((entry) => entry.contestId === contest.id)
        && contest.coveredSlots.some((slot) => {
          if (!slot.isTestData) return slot.status !== SeasonSlotStatus.CANCELLED && slot.startsAt !== null && slot.startsAt > startsAfter && slot.startsAt <= startsBy;
          const event = this.sportEvents.get(slot.sportEventId ?? '');
          return event !== undefined && event.startDate <= startsBy && eventStatuses.includes(event.status);
        })).map((contest) => contest.id).sort(),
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
      recheckReminders: async (scope, at) => {
        for (const contest of this.contests.values()) {
          const named = 'sportEventId' in scope ? contest.sportEventIds.includes(scope.sportEventId) : true;
          if (named && (contest.status === ContestStatus.OPEN || contest.status === ContestStatus.ACTIVE)) {
            this.reminderChecks.set(contest.id, at);
          }
        }
      },
      // The world records no draw rows, so none owes its receipts.
      findDrawReceiptsPendingIds: async () => [],
      findDrawReceiptsPendingOf: async () => null,
      clearDrawReceiptsPending: async () => undefined,
      recordDrawReceiptsFailed: async () => undefined,
      create: async ({ seasonSlotIds, configuration, ...input }, limits) => {
        const full = this.yearFull(input.leagueId, input.championshipYear, limits);
        if (full) return full;
        const contest = this.addContest(input.leagueId, { ...input, coveredSeasonSlotIds: [...seasonSlotIds] });
        this.addConfiguration(contest.id, configuration);
        return { status: 'created', contest };
      },
      replaceCoveredSlots: async (id, seasonSlotIds, whileIn) => {
        const existing = this.contests.get(id);
        if (!existing) throw new Error(`Record to update not found: contest ${id}`);
        if (!whileIn.includes(existing.status)) return false;
        const coverage = this.coverageOf(seasonSlotIds);
        const { sportEventIds } = coverage;
        const removed = existing.sportEventIds.filter((eventId) => !sportEventIds.includes(eventId));
        this.contests.set(id, { ...existing, ...coverage });
        for (const [pickId, pick] of this.picks) {
          if (this.entries.get(pick.entryId)?.contestId === id && removed.includes(pick.sportEventId)) {
            this.picks.delete(pickId);
          }
        }
        // The adapter keeps each entry's rows on the slots `entrySlotIdsOf` names, adding DRAFT rows.
        const rowSlotIds = entrySlotIdsOf({ contestType: existing.contestType, coveredSlots: coverage.coveredSlots });
        for (const entry of this.entries.values()) {
          if (entry.contestId !== id) continue;
          const kept = entry.slots.filter((slot) => rowSlotIds.includes(slot.contestSeasonSlotId));
          const added = rowSlotIds
            .filter((slotId) => !kept.some((slot) => slot.contestSeasonSlotId === slotId))
            .map((contestSeasonSlotId) => ({ contestSeasonSlotId, status: 'DRAFT' as const }));
          this.entries.set(entry.id, { ...entry, slots: [...kept, ...added] });
        }
        return true;
      },
      transitionStatus: async (id, transition) => this.transitionContests([id], transition).length > 0,
      transitionStatuses: async (ids, transition) => this.transitionContests(ids, transition),
      delete: async (id) => {
        this.contests.delete(id);
      },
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

  configurationRepo(): ContestConfigurationRepository {
    return {
      findByContest: async (contestId) =>
        [...this.configurations.values()].find((row) => row.contestId === contestId) ?? null,
      findByContests: async (contestIds) =>
        [...this.configurations.values()].filter((row) => contestIds.includes(row.contestId)),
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

  entryRepo(): ContestEntryRepository {
    return {
      findByIdWithSquad: async (id) => {
        const entry = this.entries.get(id);
        return entry ? this.withSquad(entry) : null;
      },
      findByContest: async (contestId) =>
        [...this.entries.values()].filter((entry) => entry.contestId === contestId).map((entry) => this.withSquad(entry)),
      findByContestWithSquad: async (contestId, options) =>
        [...this.entries.values()]
          .filter((entry) =>
            entry.contestId === contestId
            && (options?.submittedFor === undefined
              || entry.slots.some((slot) =>
                slot.contestSeasonSlotId === options.submittedFor && slot.status === 'SUBMITTED')))
          .sort((left, right) => this.byEntryOrder(left, right))
          .map((entry) => this.withSquad(entry)),
      findByContestsWithSquad: async (contestIds) =>
        [...this.entries.values()]
          .filter((entry) => contestIds.includes(entry.contestId))
          .sort((left, right) => left.contestId.localeCompare(right.contestId) || this.byEntryOrder(left, right))
          .map((entry) => this.withSquad(entry)),
      findByContestAndSquad: async (contestId, squadId) =>
        [...this.entries.values()]
          .filter((entry) => entry.contestId === contestId && entry.squadId === squadId)
          .sort((left, right) => left.entryNumber - right.entryNumber),
      findIdsByContestAndSquad: async (contestId, squadId) =>
        [...this.entries.values()]
          .filter((entry) => entry.contestId === contestId && entry.squadId === squadId)
          .sort((left, right) => left.entryNumber - right.entryNumber)
          .map((entry) => entry.id),
      findBySquadAndContests: async (squadId, contestIds) =>
        [...this.entries.values()]
          .filter((entry) => entry.squadId === squadId && contestIds.includes(entry.contestId))
          .sort((left, right) => left.contestId.localeCompare(right.contestId) || left.entryNumber - right.entryNumber)
          .map((entry) => this.withSquad(entry)),
      countForContest: async (contestId) => {
        const all = [...this.entries.values()].filter((entry) => entry.contestId === contestId);
        const submitted = all.filter((entry) => entry.slots.some((slot) => slot.status === ContestEntryStatus.SUBMITTED));
        return {
          submittedEntryCount: submitted.length,
          enteredSquadCount: new Set(submitted.map((entry) => entry.squadId)).size,
          allEntryCount: all.length,
        };
      },
      countByContests: async (contestIds) => new Map(contestIds.map((contestId) =>
        [contestId, [...this.entries.values()].filter((entry) => entry.contestId === contestId).length])),
      countSubmittedByContests: async (contestIds) => new Map(contestIds.map((contestId) =>
        [contestId, [...this.entries.values()].filter((entry) => entry.contestId === contestId
          && entry.slots.some((slot) => slot.status === ContestEntryStatus.SUBMITTED)).length])),
      create: async (input, limits) => {
        // The adapter refuses an entry once the contest is drawn, or holds its plan's entries.
        if (this.contests.get(input.contestId)?.drawnAt !== undefined) return { status: 'contestDrawn' };
        // The cap comes from the contest's highest expansion, read under the contest's lock (#980).
        const bands = this.contestExpansions.get(input.contestId) ?? [];
        const entriesPerContest = limits.entriesPerContest(bands.length > 0 ? Math.max(...bands) : null);
        if (entriesPerContest !== null
          && [...this.entries.values()].filter((entry) => entry.contestId === input.contestId).length >= entriesPerContest) {
          return { status: 'contestFull', entriesPerContest };
        }
        // The team's own entries, as the adapter reads them under the contest's lock.
        const own = [...this.entries.values()].filter((entry) => entry.contestId === input.contestId && entry.squadId === input.squadId);
        if (limits.entriesPerSquad !== null && own.length >= limits.entriesPerSquad) {
          return { status: 'squadLimitReached', entriesPerSquad: limits.entriesPerSquad };
        }
        const entryNumber = own.reduce((highest, entry) => Math.max(highest, entry.entryNumber), 0) + 1;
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
      update: async (id, updates) => {
        const existing = this.entries.get(id);
        if (!existing) throw new Error(`Record to update not found: entry ${id}`);
        const { tiebreakerValue, ...fields } = updates;
        // The adapter writes a tiebreaker onto the entry's slot rows (a roster entry has one).
        const slots = tiebreakerValue === undefined
          ? existing.slots
          : existing.slots.map((slot) => ({ ...slot, tiebreakerValue: tiebreakerValue ?? undefined }));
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

  pickRepo(): ContestEntryPickRepository {
    const ordered = () => [...this.picks.values()].sort((left, right) =>
      left.pickedAt.getTime() - right.pickedAt.getTime() || left.id.localeCompare(right.id));
    return {
      findByEntriesAndEvents: async (entryIds, sportEventIds) =>
        ordered().filter((pick) => entryIds.includes(pick.entryId) && sportEventIds.includes(pick.sportEventId)),
      findByEntriesWithParticipant: async (entryIds, options) =>
        ordered().filter((pick) => entryIds.includes(pick.entryId)
          && (options?.sportEventId === undefined || pick.sportEventId === options.sportEventId)),
      countByEntries: async (entryIds) => {
        const counts = new Map<string, number>();
        for (const pick of this.picks.values()) {
          if (entryIds.includes(pick.entryId)) {
            counts.set(pick.entryId, (counts.get(pick.entryId) ?? 0) + 1);
          }
        }
        return counts;
      },
    };
  }

  membershipRepo(): LeagueMembershipRepository {
    return {
      findByLeague: async (leagueId) =>
        [...this.memberships.values()].filter((row) => row.leagueId === leagueId),
      // One request at a time here: there is no other writer to wait for.
      lockLeague: async () => undefined,
      findByLeagues: async (leagueIds, roles) =>
        [...this.memberships.values()].filter((row) => leagueIds.includes(row.leagueId) && (roles === undefined || roles.includes(row.role))),
      findByUser: async (userId) =>
        [...this.memberships.values()].filter((row) => row.userId === userId),
      countActiveByLeagues: async () => new Map(),
      findActiveJoinedSince: async (since) => [...this.memberships.values()]
        .filter((row) => row.status === LeagueMembershipStatus.ACTIVE && row.joinedAt >= since)
        .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime() || left.id.localeCompare(right.id)),
      findByLeagueAndUser: async (leagueId, userId) =>
        [...this.memberships.values()].find((row) =>
          row.leagueId === leagueId && row.userId === userId) ?? null,
      create: async (input) => this.addMember(input.leagueId, input.userId, input),
      changeRole: async (id, role) => this.patchMembership(id, { role }),
      rejoinAsMember: async (id, joinedAt) => this.memberships.get(id)?.status === LeagueMembershipStatus.INACTIVE
        ? this.patchMembership(id, { role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE, joinedAt })
        : null,
      inactivate: async (id) => this.memberships.get(id)?.status === LeagueMembershipStatus.ACTIVE
        ? this.patchMembership(id, { status: LeagueMembershipStatus.INACTIVE })
        : null,
    };
  }

  squadRepo(): SquadRepository {
    const details = (squad: Squad): SquadDetails => ({
      ...squad,
      members: [...this.squadMemberships.values()]
        .filter((row) => row.squadId === squad.id)
        .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime())
        .flatMap((membership) => {
          const user = this.users.get(membership.userId);
          const leagueRole = [...this.memberships.values()]
            .find((row) => row.leagueId === squad.leagueId && row.userId === membership.userId)?.role ?? null;
          return user ? [{ membership, user, leagueRole }] : [];
        }),
    });
    return {
      findById: async (id) => this.squads.get(id) ?? null,
      findByLeague: async (leagueId, includeInactive = false) =>
        [...this.squads.values()].filter((squad) =>
          squad.leagueId === leagueId && (includeInactive || squad.isActive)),
      findDetailsById: async (id) => {
        const squad = this.squads.get(id);
        return squad ? details(squad) : null;
      },
      findDetailsByLeague: async (leagueId) =>
        [...this.squads.values()].filter((squad) => squad.leagueId === leagueId).map(details),
      countActiveByLeague: async (leagueId) =>
        [...this.squads.values()].filter((squad) => squad.leagueId === leagueId && squad.isActive).length,
      findByLeagueAndName: async (leagueId, name) =>
        [...this.squads.values()].find((squad) =>
          squad.leagueId === leagueId && squad.name === name) ?? null,
      create: async (input) => this.addSquad(input.leagueId, input.name, input),
      editDetails: async (id, details) => this.patchSquad(id, details),
      inactivate: async (id) => this.patchSquad(id, { isActive: false }),
      activate: async (id) => this.patchSquad(id, { isActive: true }),
    };
  }

  squadMembershipRepo(): SquadMembershipRepository {
    const active = (row: SquadMembership) => row.status === SquadMembershipStatus.ACTIVE;
    return {
      findBySquad: async (squadId) =>
        [...this.squadMemberships.values()].filter((row) => row.squadId === squadId && active(row)),
      findBySquads: async (squadIds) =>
        [...this.squadMemberships.values()].filter((row) => squadIds.includes(row.squadId) && active(row)),
      findBySquadAndUser: async (squadId, userId) =>
        [...this.squadMemberships.values()].find((row) =>
          row.squadId === squadId && row.userId === userId) ?? null,
      // The adapter prefers the ACTIVE row when a user has several in a league.
      findByLeagueAndUser: async (leagueId, userId) => {
        const rows = [...this.squadMemberships.values()].filter((row) =>
          row.leagueId === leagueId && row.userId === userId);
        return rows.find((row) => row.status === SquadMembershipStatus.ACTIVE) ?? rows.at(0) ?? null;
      },
      findByLeagueAndUserWithSquadName: async (leagueId, userId) => {
        const rows = [...this.squadMemberships.values()].filter((row) =>
          row.leagueId === leagueId && row.userId === userId);
        const membership = rows.find((row) => row.status === SquadMembershipStatus.ACTIVE) ?? rows.at(0);
        const squad = membership ? this.squads.get(membership.squadId) : undefined;
        return membership && squad ? { ...membership, squadName: squad.name } : null;
      },
      findByLeagueUsersWithSquadName: async (people) => [...this.squadMemberships.values()].flatMap((row) => {
        const squad = this.squads.get(row.squadId);
        return squad && people.some(({ leagueId, userId }) => row.leagueId === leagueId && row.userId === userId)
          ? [{ ...row, squadName: squad.name }]
          : [];
      }),
      create: async (input) => this.addSquadMember(input.squadId, input.userId, input),
      reactivate: async (id, joinedAt) => this.squadMemberships.get(id)?.status === SquadMembershipStatus.INACTIVE
        ? this.patchSquadMembership(id, { status: SquadMembershipStatus.ACTIVE, joinedAt })
        : null,
      reseat: async (id, squadId, joinedAt) => this.squadMemberships.get(id)?.status === SquadMembershipStatus.INACTIVE
        ? this.patchSquadMembership(id, { squadId, status: SquadMembershipStatus.ACTIVE, joinedAt })
        : null,
      inactivate: async (id) => this.squadMemberships.get(id)?.status === SquadMembershipStatus.ACTIVE
        ? this.patchSquadMembership(id, { status: SquadMembershipStatus.INACTIVE })
        : null,
    };
  }

  leagueRepo(): LeagueRepository {
    return fakeLeagueRepo({
      findById: async (id) => this.leagues.get(id) ?? null,
      findByIds: async (ids) => ids.flatMap((id) => this.leagues.get(id) ?? []),
      findActive: async () => [...this.leagues.values()].filter((league) => league.isActive),
    });
  }

  userRepo(): UserRepository {
    return fakeUserRepo({
      findById: async (id) => this.users.get(id) ?? null,
      findByIds: async (ids) => [...this.users.values()].filter((user) => ids.includes(user.id)),
      // ACTIVE memberships only, as the port says.
      findActiveByLeague: async (leagueId) => {
        const memberIds = new Set([...this.memberships.values()]
          .filter((membership) => membership.leagueId === leagueId && membership.status === LeagueMembershipStatus.ACTIVE)
          .map((membership) => membership.userId));
        return [...this.users.values()].filter((user) => memberIds.has(user.id));
      },
      findActiveByLeagues: async (leagueIds, roles) => {
        const memberIds = new Set([...this.memberships.values()]
          .filter((membership) => leagueIds.includes(membership.leagueId) && membership.status === LeagueMembershipStatus.ACTIVE
            && (roles === undefined || roles.includes(membership.role)))
          .map((membership) => membership.userId));
        return [...this.users.values()].filter((user) => memberIds.has(user.id));
      },
    });
  }

  /** Every sport league, named by its id: the emails about an event name its sport league. */
  sportLeagueRepo(): Pick<SportLeagueRepository, 'findById'> {
    return { findById: async (id) => ({ id, name: id }) as SportLeague };
  }

  /** The events that pass, by start date as the database orders them. */
  private eventsWhere(passes: (event: SportEvent) => boolean): SportEvent[] {
    return [...this.sportEvents.values()].filter(passes).sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  }

  sportEventRepo(): SportEventRepository {
    return fakeSportEventRepo({
      findById: async (id) => this.sportEvents.get(id) ?? null,
      findByIds: async (ids) => ids.flatMap((id) => this.sportEvents.get(id) ?? []),
      // Each read ordered by start, as the database orders them.
      findBySportInStatuses: async (sport, statuses, audience) => this.eventsWhere((event) => event.sport === sport && statuses.includes(event.status)
        && (!audience.forMember || (event.status !== SportEventStatus.DRAFT && this.isSportLeagueOn(event.sportLeagueId)))),
      findBySeason: async (sportLeagueSeasonId, audience) => this.eventsWhere((event) => event.sportLeagueSeasonId === sportLeagueSeasonId
        && (!audience.forMember || event.status !== SportEventStatus.DRAFT)),
      findBySportLeague: async (sportLeagueId, statuses) => this.eventsWhere((event) => event.sportLeagueId === sportLeagueId
        && (statuses === undefined || statuses.includes(event.status))),
      findDraftsWithSlotStartingWithin: async (after, by) => this.eventsWhere((event) => event.status === SportEventStatus.DRAFT
        && this.hasSlotStillToStartWithin(event.id, { after, by })),
      findPreviousEditionIds: async (id) => previousEditionIdsAmong([...this.sportEvents.values()], id),
      findSlots: async (ids) => new Map(ids.map((id) => [id, this.seasonSlotsOf(id)])),
      countParticipants: async (ids) =>
        new Map(ids.map((id) => [id, this.fieldSizes.get(id) ?? 0])),
      transitionStatus: async (id, transition) => {
        const existing = this.sportEvents.get(id);
        if (!existing || existing.status !== transition.from) return null;
        const next: SportEvent = { ...existing, status: transition.to, ...(transition.endDate && { endDate: transition.endDate }) };
        this.sportEvents.set(id, next);
        this.backgroundJobs.push(...(transition.jobs ?? []));
        return next;
      },
    });
  }

  /** The guarded status write `transitionStatuses` makes, and the jobs it writes with the contests it moved. */
  private transitionContests(ids: readonly string[], transition: ContestStatusTransition): string[] {
    const moved = ids.filter((id) => this.transitionContest(id, transition));
    if (moved.length > 0) this.backgroundJobs.push(...(transition.jobs?.(moved) ?? []));
    return moved;
  }

  /** Whether one contest moved. */
  private transitionContest(id: string, transition: ContestStatusTransition): boolean {
    const existing = this.contests.get(id);
    if (!existing || !transition.from.includes(existing.status)) return false;
    this.contests.set(id, {
      ...existing,
      status: transition.to,
      ...(transition.openedAt && { openedAt: transition.openedAt }),
      ...(transition.endsAt && { endsAt: transition.endsAt }),
    });
    if (transition.nextReminderAt) this.reminderChecks.set(id, transition.nextReminderAt);
    return true;
  }

  standingRepo(): ContestEntryStandingRepository {
    return {
      findByContest: async (contestId) =>
        [...this.standings.values()].filter((row) => row.contestId === contestId),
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
      // One per entry, keeping an entry's row id, as the adapter's update in place.
      upsertMany: async (_contestId, writes) => {
        for (const write of writes) {
          this.standings.set(write.contestEntryId, { id: this.standings.get(write.contestEntryId)?.id ?? this.nextId('standing'), ...write });
        }
      },
    };
  }

  slotStandingRepo(): ContestEntrySlotStandingRepository {
    return {
      findByContest: async (contestId) =>
        [...this.slotStandings.values()].filter((row) => row.contestId === contestId),
      findByContests: async (contestIds) =>
        [...this.slotStandings.values()].filter((row) => contestIds.includes(row.contestId)),
      findSlotsSettled: async (slots) => new Set([...this.slotStandings.values()]
        .filter((row) => slots.some((slot) => slot.contestId === row.contestId && slot.contestSeasonSlotId === row.contestSeasonSlotId))
        .map((row) => row.contestSeasonSlotId)),
      upsertMany: async (contestId, writes) => {
        const slots = new Set(writes.map((write) => write.contestSeasonSlotId));
        const written = new Set(writes.map((write) => `${write.contestEntryId}:${write.contestSeasonSlotId}`));
        for (const [key, row] of this.slotStandings) {
          if (row.contestId === contestId && slots.has(row.contestSeasonSlotId) && !written.has(key)) this.slotStandings.delete(key);
        }
        for (const write of writes) {
          const key = `${write.contestEntryId}:${write.contestSeasonSlotId}`;
          this.slotStandings.set(key, { id: this.slotStandings.get(key)?.id ?? this.nextId('slot-standing'), ...write });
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
   * game picks passes `predictions` and `matches` from an `InMemoryGamePicks` over it.
   */
  contestServiceDeps(overrides: Partial<ContestServiceDeps> = {}): ContestServiceDeps {
    return {
      contests: this.contestRepo(),
      // The world keeps no Game player scores (#2030).
      compositeTotals: { findCompositeTotals: async () => [] },
      configurations: this.configurationRepo(),
      entries: this.entryRepo(),
      picks: this.pickRepo(),
      predictions: { findByEntriesAndEvent: async () => [], findByEntriesAndEvents: async () => [] },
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
      matches: { findBySportEvent: async () => [], findBySportEvents: async () => [] },
      leaderboardSnapshots: this.leaderboardSnapshots,
      leaderboardRebuilds: {
        contestsChanged: async (contestIds) => {
          this.leaderboardRebuildsAsked.push([...contestIds]);
        },
      },
      standings: this.standingRepo(),
      slotStandings: this.slotStandingRepo(),
      memberships: this.membershipRepo(),
      squads: this.squadRepo(),
      squadMemberships: this.squadMembershipRepo(),
      leagues: this.leagueRepo(),
      users: this.userRepo(),
      sportEvents: this.sportEventRepo(),
      sportLeagues: this.sportLeagueRepo(),
      eventParticipants: fieldReads(async () => []),
      tiers: { tierSetSlots: async () => new Map() },
      planEntitlements: this.planEntitlements(),
      ...overrides,
    };
  }
}
