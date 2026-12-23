/**
 * What a root admin does with an override after entering it (#3281; rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*, cases R1 to R3 and the two findings' actions): remove
 * it, keep it over the feed, put a replaced fill's value back, or acknowledge the replacement.
 * The same for every fact: the fact's policy says what is allowed, its value access reads and
 * writes the value through the fact's own owner, and the override's owner writes the row, all in
 * the route's one unit of work. Each action's consequence is worked out by the one function the
 * read uses (rules/service-rules.md §4 *A root admin action answers its consequence before it is taken*).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ListedStandingAdminOverride, ScopeLocks, SlotStatusState, SportEventRepository } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import {
  adminOverrideKeyOf,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRemoval,
  eventFeedRef,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  type AdminOverrideConsequence,
  type AdminOverrideFactAt,
  type AdminOverrideLocation,
  type AdminOverrideRecord,
  type AdminOverrideRemovalConsequence,
  type AdminOverrideStoredValue,
  type AutomaticResettle,
  type EventSyncKind,
  type FactSource,
  type FeedFactSource,
  type ProviderCode,
  type QueuedResettle,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { IngestionService } from '../ingestion/ingestion-service';
import type { SlotResettleService } from '../events/slot-resettle-service';
import { ADMIN_OVERRIDE_FACT_POLICIES, type AdminOverridePolicy, type AdminOverrideFactPolicy, type AdminOverrideFactValues } from './fact-policies';
import { isReplacedFill, VALUE_CHANGING_ACTIONS, type AdminOverrideOffers } from './admin-override-offers';
import { eachFactRead } from './each-fact-read';
import { lockScopeOfFacts } from './scope-locks';
import { valueRemovalWrites } from './admin-entry';

export class AdminOverrideError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'AdminOverrideError';
  }
}

type AdminSource = Extract<FactSource, { kind: 'ADMIN' }>;

/** One read of a fact on the row an override is keyed by: its value, and what a change to it would leave behind, answered from that same read. */
export interface AdminOverrideFactState<Value> {
  /** What the fact holds now; null for none. */
  value: Value | null;
  /**
   * The settled slot a change to the value now leaves behind, which then settles again by itself
   * (#3060); null where no contest has settled on it. Asked only for an action that changes the
   * value, by the same rule as `settledSlotsOf`, from the bracket the read already holds.
   */
  settledSlot: () => Promise<SlotStatusState | null>;
}

/** Where an override of some facts has its value: its id, its fact and its location (#3492). */
export type AdminOverrideWhere<Fact extends AdminOverrideFact = AdminOverrideFact> = { id: string } & AdminOverrideFactAt<Fact>;

// Every access and reads type below declares its members as function-typed properties, never
// methods: a method's parameter is bivariant, so one fact's access would widen to every fact's and
// take another fact's override (#3492 review N1).

/**
 * One fact's reads for many overrides at once, each a fixed number of statements however many: what
 * the read of an override and the Findings page's offered actions (#3349) both ask, built from the
 * repositories alone. Typed by the facts it serves, like its access.
 */
export interface AdminOverrideFactReads<Value, Fact extends AdminOverrideFact> {
  /** What the fact holds now on each override's row, by override id (null for none): one read for them all, however many. */
  readValues: (overrides: readonly AdminOverrideWhere<Fact>[]) => Promise<ReadonlyMap<string, Value | null>>;
  /**
   * The settled slot a change to each override's value now leaves behind, which then settles again
   * by itself (#3060), by override id: null where no contest has settled on it.
   */
  settledSlotsOf: (overrides: readonly AdminOverrideWhere<Fact>[]) => Promise<ReadonlyMap<string, SlotStatusState | null>>;
  /**
   * The overrides whose removal could no longer undo what the entry did, given the settled slot each
   * leaves behind (#3284): Remove is then not offered, so it never claims to put back what stays
   * ended. None for a fact whose removal a re-settle counts like any change.
   */
  removalsEndedOf: (overrides: readonly AdminOverrideWhere<Fact>[], settled: ReadonlyMap<string, SlotStatusState | null>) => Promise<ReadonlySet<string>>;
}

/**
 * One fact's value on the row an override is keyed by, read and written through the fact's own
 * owner. Typed by the facts it serves: an override of them is at its fact's own kind of location by
 * its type (#3492), so an access never checks which ids it was given.
 */
export interface AdminOverrideFactAccess<Value, Fact extends AdminOverrideFact> extends AdminOverrideFactReads<Value, Fact> {
  /** The fact as it is now, in one read of its owner's rows. */
  read: (override: AdminOverrideRecord<Fact>) => Promise<AdminOverrideFactState<Value>>;
  /** Writes the value in the admin's name through the fact's owner writer, null clearing it. */
  write: (override: AdminOverrideRecord<Fact>, value: Value | null, source: AdminSource, at: Date) => Promise<void>;
  /** What brings the fact's own value back once a correction of it is removed: the feed (#3502), the calculation (#3287), or nothing for a fact only a fill overrides, whose removal clears it. */
  afterRemoval: AdminOverrideAfterRemoval<AdminOverrideFeedAccess<Value, Fact>, Fact>;
}

/**
 * What follows the removal of a correction of a fact, declared once per fact (rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override* item 4): read by the offer of Remove and by `remove()`.
 * - CLEARS: only a fill overrides the fact, and a fill's removal clears its value
 * - FEED: the feed writes the fact back (#3502), by the event's sync or the value the correction held out
 * - RECALCULATES: a calculation writes the fact (a tier, a price, #3287), and runs again for the row in the removal
 */
export type AdminOverrideAfterRemoval<Feed, Fact extends AdminOverrideFact> =
  | { kind: 'CLEARS' }
  | ({ kind: 'FEED' } & Feed)
  | { kind: 'RECALCULATES'; recalculate: (override: AdminOverrideRecord<Fact>, at: Date) => Promise<void> };


/**
 * How the feed's value of a fact comes back once a correction of it is removed (#3502, #3285),
 * declared by the fact: by its event's syncs, queued as Sync now while the event can still run
 * them, or, for a fact no run can be queued for (a participant's own fact), by the feed's next
 * write of it.
 */
export const AdminOverrideFeedReturn = {
  /** The event's syncs that write the fact, queued while the event can still run them. */
  EVENT_SYNC: 'EVENT_SYNC',
  /** The feed's next write of the fact, by a sync selected for its league: nothing is queued for it. */
  NEXT_FEED_WRITE: 'NEXT_FEED_WRITE',
  /** The league's events sync of the event's Season (an event's own name or venue, #3285), queued while one can run for it. */
  LEAGUE_EVENTS_SYNC: 'LEAGUE_EVENTS_SYNC',
} as const;

/** The league events sync that writes an override's value back: the provider it reads, and whether one can be queued now. */
export interface LeagueEventsSyncOfOverride {
  providerCode: ProviderCode;
  /** Whether a Sync now of it would run now: the league's events have a provider, and it has an id for the event's Season. */
  runs: boolean;
}

/** How one fact's feed value comes back, by `AdminOverrideFeedReturn`. Typed by the fact, so its override's location is its own. */
export type AdminOverrideFeedReturnOf<Fact extends AdminOverrideFact> =
  | {
    by: typeof AdminOverrideFeedReturn.EVENT_SYNC;
    /** Never empty: a fact the feed writes back is written by at least one of the event's syncs. */
    syncKinds: readonly [EventSyncKind, ...EventSyncKind[]];
    /** The event whose syncs write the override's value. */
    sportEventIdOf: (override: AdminOverrideRecord<Fact>) => string;
  }
  | {
    by: typeof AdminOverrideFeedReturn.NEXT_FEED_WRITE;
    /** The provider a sync that writes the fact reads for the override's league, or null where none is selected: whose value the feed's next write is. */
    selectedProviderOf: (override: AdminOverrideRecord<Fact>) => Promise<ProviderCode | null>;
  }
  | {
    by: typeof AdminOverrideFeedReturn.LEAGUE_EVENTS_SYNC;
    /** The league's events sync of the override's event's Season; null where no provider syncs the league's events. */
    syncOf: (override: AdminOverrideRecord<Fact>) => Promise<LeagueEventsSyncOfOverride | null>;
    /** Queues that sync as the root admin's Sync now, with its usual dedupe key: a waiting one is joined. */
    queueSync: (override: AdminOverrideRecord<Fact>, admin: { userId: string }) => Promise<void>;
  };

/**
 * How the feed writes a fact back once a correction of it is removed (#3502): as its `returns`
 * declares, and otherwise the fact's owner writer taking the feed's value the correction held
 * out, as the feed's.
 */
export interface AdminOverrideFeedAccess<Value, Fact extends AdminOverrideFact> {
  returns: AdminOverrideFeedReturnOf<Fact>;
  write: (override: AdminOverrideRecord<Fact>, value: Value, source: FeedFactSource, at: Date) => Promise<void>;
  /**
   * The fact's unstated value (#3510): what its row holds while no feed and no admin has said
   * otherwise, the value the row is created with. A removed correction holding out no feed value
   * writes it, so Remove always leaves a definite value. Null for a fact that can be empty.
   */
  unstatedValue: Value | null;
  /**
   * Whether the fact's sync leaves the value a correction wrote in place even once the correction
   * is gone (#3284: a cancelled game, which the score sync never moves back on its own). Removing
   * such a correction while the sync runs writes the unstated value first, and the queued sync
   * writes the feed's from there; true needs an unstated value. While the sync cannot run, Remove
   * is not offered: neither the unstated value nor a held one would be the feed's again.
   */
  syncLeavesCorrectedValue: boolean;
}

/** Every enterable fact's reads, exhaustively: a new fact does not compile without them. */
export type AdminOverrideFactReadsByFact = { readonly [Fact in AdminOverrideFact]: AdminOverrideFactReads<AdminOverrideFactValues[Fact], Fact> };

/** Every enterable fact's value access, exhaustively: a new fact does not compile without one. */
export type AdminOverrideFactAccesses = { readonly [Fact in AdminOverrideFact]: AdminOverrideFactAccess<AdminOverrideFactValues[Fact], Fact> };

/** A fact's policy and reads with its value in stored form, so one code path serves every fact. */
export interface StoredFactReads<Fact extends AdminOverrideFact> {
  policy: AdminOverridePolicy;
  /** Whether two stored values of the override are the same value, by the fact's one equality. */
  equal: (override: Pick<AdminOverrideRecord, 'id'>, a: AdminOverrideStoredValue, b: AdminOverrideStoredValue) => boolean;
  readValues: (overrides: readonly AdminOverrideWhere<Fact>[]) => Promise<ReadonlyMap<string, AdminOverrideStoredValue | null>>;
  settledSlotsOf: (overrides: readonly AdminOverrideWhere<Fact>[]) => Promise<ReadonlyMap<string, SlotStatusState | null>>;
  removalsEndedOf: (overrides: readonly AdminOverrideWhere<Fact>[], settled: ReadonlyMap<string, SlotStatusState | null>) => Promise<ReadonlySet<string>>;
}

/** Every fact's stored-form reads, by fact. */
export type StoredFactReadsByFact = { readonly [Fact in AdminOverrideFact]: StoredFactReads<Fact> };

/** A fact's policy and access with its value in stored form, so one code path serves every fact. */
export interface StoredFactAccess<Fact extends AdminOverrideFact> extends StoredFactReads<Fact> {
  /** A stored value of the override read and written again through the fact's codec: what one value column hands another. */
  recoded: (override: Pick<AdminOverrideRecord, 'id'>, stored: AdminOverrideStoredValue) => AdminOverrideStoredValue;
  read: (override: AdminOverrideRecord<Fact>) => Promise<AdminOverrideFactState<AdminOverrideStoredValue>>;
  write: (override: AdminOverrideRecord<Fact>, value: AdminOverrideStoredValue | null, source: AdminSource, at: Date) => Promise<void>;
  afterRemoval: AdminOverrideAfterRemoval<AdminOverrideFeedAccess<AdminOverrideStoredValue, Fact>, Fact>;
}

/** Every fact's stored access, by fact. */
export type StoredFactAccesses = { readonly [Fact in AdminOverrideFact]: StoredFactAccess<Fact> };

/**
 * The stored access of an override's fact: what every action reads and writes the override's value
 * through. Typed by the override's fact, so the access takes the override as it is.
 */
function storedFactAccessOf<Fact extends AdminOverrideFact>(facts: StoredFactAccesses, override: { fact: Fact }): StoredFactAccess<Fact> {
  return facts[override.fact];
}

/** Joins one fact's policy to its reads through the fact's codec. */
function storedFactRead<Value, Fact extends AdminOverrideFact>(policy: AdminOverrideFactPolicy<Value>, reads: AdminOverrideFactReads<Value, Fact>): StoredFactReads<Fact> {
  return {
    policy: policy.policy,
    equal: (override, a, b) => policy.equal(policy.fromStored(a, override.id), policy.fromStored(b, override.id)),
    readValues: async (overrides) => new Map([...await reads.readValues(overrides)].map(([id, value]) => [id, value === null ? null : policy.toStored(value)] as const)),
    settledSlotsOf: (overrides) => reads.settledSlotsOf(overrides),
    removalsEndedOf: (overrides, settled) => reads.removalsEndedOf(overrides, settled),
  };
}

/** Joins one fact's policy to its access through the fact's codec. */
function storedFactAccess<Value, Fact extends AdminOverrideFact>(policy: AdminOverrideFactPolicy<Value>, access: AdminOverrideFactAccess<Value, Fact>): StoredFactAccess<Fact> {
  return {
    ...storedFactRead(policy, access),
    recoded: (override, stored) => policy.toStored(policy.fromStored(stored, override.id)),
    read: async (override) => {
      const { value, settledSlot } = await access.read(override);
      return { value: value === null ? null : policy.toStored(value), settledSlot };
    },
    write: (override, value, source, when) => access.write(override, value === null ? null : policy.fromStored(value, override.id), source, when),
    afterRemoval: access.afterRemoval.kind === 'FEED' ? { kind: 'FEED', ...storedFeedAccess(policy, access.afterRemoval) } : access.afterRemoval,
  };
}

/** Joins a fact's feed write-back to its policy through the fact's codec. */
function storedFeedAccess<Value, Fact extends AdminOverrideFact>(policy: AdminOverrideFactPolicy<Value>, feed: AdminOverrideFeedAccess<Value, Fact>): AdminOverrideFeedAccess<AdminOverrideStoredValue, Fact> {
  return {
    returns: feed.returns,
    write: (override, value, source, when) => feed.write(override, policy.fromStored(value, override.id), source, when),
    unstatedValue: feed.unstatedValue === null ? null : policy.toStored(feed.unstatedValue),
    syncLeavesCorrectedValue: feed.syncLeavesCorrectedValue,
  };
}

/** Every fact's reads joined to its policy: one line per fact, so each pairing is checked by the compiler. */
export function storedFactReads(reads: AdminOverrideFactReadsByFact): StoredFactReadsByFact {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF], reads[AdminOverrideFact.GAME_KICKOFF]),
    [AdminOverrideFact.GAME_PERIOD_SCORES]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES], reads[AdminOverrideFact.GAME_PERIOD_SCORES]),
    [AdminOverrideFact.GAME_SIDE_SCORE]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE], reads[AdminOverrideFact.GAME_SIDE_SCORE]),
    [AdminOverrideFact.STROKE_PLAY_ROUND]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.STROKE_PLAY_ROUND], reads[AdminOverrideFact.STROKE_PLAY_ROUND]),
    [AdminOverrideFact.FIELD_ROW_RANKING]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_RANKING], reads[AdminOverrideFact.FIELD_ROW_RANKING]),
    [AdminOverrideFact.FIELD_ROW_SEED]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_SEED], reads[AdminOverrideFact.FIELD_ROW_SEED]),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], reads[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]),
    [AdminOverrideFact.FIELD_ROW_STATUS]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS], reads[AdminOverrideFact.FIELD_ROW_STATUS]),
    [AdminOverrideFact.SEASON_SCHEDULE_STATE]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SCHEDULE_STATE], reads[AdminOverrideFact.SEASON_SCHEDULE_STATE]),
    [AdminOverrideFact.SEASON_SLOT_START]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SLOT_START], reads[AdminOverrideFact.SEASON_SLOT_START]),
    [AdminOverrideFact.PARTICIPANT_NAME]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.PARTICIPANT_NAME], reads[AdminOverrideFact.PARTICIPANT_NAME]),
    [AdminOverrideFact.PARTICIPANT_NATIONALITY]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.PARTICIPANT_NATIONALITY], reads[AdminOverrideFact.PARTICIPANT_NATIONALITY]),
    [AdminOverrideFact.PARTICIPANT_STATUS]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.PARTICIPANT_STATUS], reads[AdminOverrideFact.PARTICIPANT_STATUS]),
    [AdminOverrideFact.SLOT_VALUATION_TIER]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_TIER], reads[AdminOverrideFact.SLOT_VALUATION_TIER]),
    [AdminOverrideFact.SLOT_VALUATION_PRICE]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_PRICE], reads[AdminOverrideFact.SLOT_VALUATION_PRICE]),
    [AdminOverrideFact.EVENT_NAME]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.EVENT_NAME], reads[AdminOverrideFact.EVENT_NAME]),
    [AdminOverrideFact.EVENT_VENUE]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.EVENT_VENUE], reads[AdminOverrideFact.EVENT_VENUE]),
    [AdminOverrideFact.GAME_STATUS]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS], reads[AdminOverrideFact.GAME_STATUS]),
  };
}

/** Every fact's access joined to its policy: one line per fact, so each pairing is checked by the compiler. */
export function storedFactAccesses(accesses: AdminOverrideFactAccesses): StoredFactAccesses {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF], accesses[AdminOverrideFact.GAME_KICKOFF]),
    [AdminOverrideFact.GAME_PERIOD_SCORES]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES], accesses[AdminOverrideFact.GAME_PERIOD_SCORES]),
    [AdminOverrideFact.GAME_SIDE_SCORE]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE], accesses[AdminOverrideFact.GAME_SIDE_SCORE]),
    [AdminOverrideFact.STROKE_PLAY_ROUND]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.STROKE_PLAY_ROUND], accesses[AdminOverrideFact.STROKE_PLAY_ROUND]),
    [AdminOverrideFact.FIELD_ROW_RANKING]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_RANKING], accesses[AdminOverrideFact.FIELD_ROW_RANKING]),
    [AdminOverrideFact.FIELD_ROW_SEED]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_SEED], accesses[AdminOverrideFact.FIELD_ROW_SEED]),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]),
    [AdminOverrideFact.FIELD_ROW_STATUS]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS], accesses[AdminOverrideFact.FIELD_ROW_STATUS]),
    [AdminOverrideFact.SEASON_SCHEDULE_STATE]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SCHEDULE_STATE], accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE]),
    [AdminOverrideFact.SEASON_SLOT_START]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SLOT_START], accesses[AdminOverrideFact.SEASON_SLOT_START]),
    [AdminOverrideFact.PARTICIPANT_NAME]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.PARTICIPANT_NAME], accesses[AdminOverrideFact.PARTICIPANT_NAME]),
    [AdminOverrideFact.PARTICIPANT_NATIONALITY]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.PARTICIPANT_NATIONALITY], accesses[AdminOverrideFact.PARTICIPANT_NATIONALITY]),
    [AdminOverrideFact.PARTICIPANT_STATUS]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.PARTICIPANT_STATUS], accesses[AdminOverrideFact.PARTICIPANT_STATUS]),
    [AdminOverrideFact.SLOT_VALUATION_TIER]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_TIER], accesses[AdminOverrideFact.SLOT_VALUATION_TIER]),
    [AdminOverrideFact.SLOT_VALUATION_PRICE]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_PRICE], accesses[AdminOverrideFact.SLOT_VALUATION_PRICE]),
    [AdminOverrideFact.EVENT_NAME]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.EVENT_NAME], accesses[AdminOverrideFact.EVENT_NAME]),
    [AdminOverrideFact.EVENT_VENUE]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.EVENT_VENUE], accesses[AdminOverrideFact.EVENT_VENUE]),
    [AdminOverrideFact.GAME_STATUS]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS], accesses[AdminOverrideFact.GAME_STATUS]),
  };
}

export type AdminOverrideAction = AdminOverrideConsequence['action'];

/** An override as its screen reads it: the row, what its fact holds now, and what each action offered now would do. */
export interface AdminOverrideView {
  override: AdminOverrideRecord;
  /** What the fact holds now, in stored form; null for none. */
  value: AdminOverrideStoredValue | null;
  consequences: AdminOverrideConsequence[];
  /**
   * Whether a change to its value is refused because every contest its settled slot reaches is in a
   * championship year its league closed (#3346): it then offers no action that changes the value.
   */
  yearClosed: boolean;
}

/** A standing override as the list of every one reads it, with what its fact holds now (in stored form; null for none). */
export interface StandingAdminOverrideView {
  override: ListedStandingAdminOverride;
  value: AdminOverrideStoredValue | null;
}

/** What an action answers: the override it acted on, where its value is (to re-read by), and what it did. */
export interface AdminOverrideActionResult {
  adminOverrideId: string;
  fact: AdminOverrideFact;
  /** Where its value is: its event's row, or its Season (#2644). */
  where: AdminOverrideLocation;
  consequence: AdminOverrideConsequence;
  /** The automatic Re-settle the change left waiting, and when it is due; null where the action wrote no change to a settled result. */
  resettleQueued: QueuedResettle | null;
}


/** What the override offers now: each action with its consequence, and whether a change of its value is refused for a closed year. */
interface OfferedActions {
  consequences: AdminOverrideConsequence[];
  yearClosed: boolean;
}

export interface AdminOverrideActionsDeps {
  overrides: Pick<AdminOverrideRepository, 'find' | 'standingOverrides' | 'open' | 'keepOverFeed' | 'closeByAdmin'>;
  /** The scope's lock an action takes before it reads the fact (#3501), through the one scope-lock port (#3555). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  facts: StoredFactAccesses;
  findings: Pick<ProviderSyncFindingService, 'resolveOfOverrideByAdmin' | 'overrideHasOpenFinding'>;
  /** Which actions the override offers now: the one rule the Findings rows share (#3349). */
  offers: Pick<AdminOverrideOffers, 'offeredOf'>;
  /** A root admin's Sync now on the override's event: how a removed correction brings the feed's value back while the event can still be synced. */
  sync: Pick<IngestionService, 'syncSportEvent' | 'eventSyncCheckOf'>;
  /** The override's event: whether its syncs can run now, and the provider each reads. */
  events: Pick<SportEventRepository, 'findSyncState'>;
  /** The automatic Re-settle a change to a settled result is followed by (#3060): what it reaches, and when the one queued is due. */
  resettles: Pick<SlotResettleService, 'automaticResettleOf' | 'queuedResettleOf'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class AdminOverrideActions {
  constructor(private readonly deps: AdminOverrideActionsDeps) {}

  /** The override, its fact's value now and each action it offers now with its consequence. 404 ADMIN_OVERRIDE_NOT_FOUND. */
  async get(overrideId: string): Promise<AdminOverrideView> {
    const override = await this.require(overrideId);
    const state = await storedFactAccessOf(this.deps.facts, override).read(override);
    return { override, value: state.value, ...await this.consequencesOf(override, state) };
  }

  /**
   * Every standing override in every league, oldest entry first, each with what its fact holds now
   * (#3283): what a root admin holds by hand. The overrides in one read, then each fact's values in
   * one read of its owner's rows, however many overrides.
   */
  async listStanding(): Promise<StandingAdminOverrideView[]> {
    const standing = await this.deps.overrides.standingOverrides();
    const values = await eachFactRead(standing, (fact, ofFact) => this.deps.facts[fact].readValues(ofFact));
    return standing.map((override) => ({ override, value: values.get(override.id) ?? null }));
  }

  /**
   * Removes a standing override (R1, R2): a fill's value is cleared, and the feed's next run
   * writes whatever it states; a correction's feed value comes back as `removalOf` answers (#3502):
   * by the event's sync, queued here as a root admin's Sync now, while that sync would run, and
   * otherwise by writing the feed's value the correction held out, now; for a fact no run can be
   * queued for (#3285), by that held value, or else by the feed's next write; for an event's own
   * name or venue (#3285), by that held value, or else by the league's events sync of the event's
   * Season, queued here. The override
   * closes as released, carrying what it held, and its open disagreement finding resolves. 404
   * ADMIN_OVERRIDE_NOT_FOUND; 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED for an override that no
   * longer stands, or a correction whose event's sync would not run and that holds no feed
   * value; 409 ADMIN_OVERRIDE_YEAR_CLOSED by its own rule.
   */
  async remove(overrideId: string, admin: { userId: string; email: string }): Promise<AdminOverrideActionResult> {
    const { override, value, consequence } = await this.offered(overrideId, ProviderSyncFindingAction.REMOVE_OVERRIDE);
    const at = this.deps.now();
    const closed = await this.deps.overrides.closeByAdmin(override.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.userId, closedAt: at, closedValue: value });
    if (!closed) throw notOffered(override, ProviderSyncFindingAction.REMOVE_OVERRIDE);
    const fact = storedFactAccessOf(this.deps.facts, override);
    switch (consequence.removal) {
      case AdminOverrideRemoval.CLEARS_VALUE:
        await fact.write(override, null, { kind: 'ADMIN', userId: admin.userId, note: override.note }, at);
        break;
      case AdminOverrideRemoval.SYNCS_FEED: {
        const { returns } = feedOf(fact, override);
        switch (returns.by) {
          case AdminOverrideFeedReturn.EVENT_SYNC:
            await this.deps.sync.syncSportEvent(returns.sportEventIdOf(override), returns.syncKinds, admin.userId, admin.email);
            break;
          case AdminOverrideFeedReturn.LEAGUE_EVENTS_SYNC:
            await returns.queueSync(override, admin);
            break;
          case AdminOverrideFeedReturn.NEXT_FEED_WRITE:
            throw new Error(`Admin override ${override.id} of ${override.fact} has no sync to queue.`);
        }
        break;
      }
      case AdminOverrideRemoval.WRITES_HELD_FEED_VALUE:
        // Written once the override has closed, so the feed's value meets no standing override.
        await feedOf(fact, override).write(override, consequence.feedValue, { kind: 'FEED', providerCode: consequence.providerCode }, at);
        break;
      case AdminOverrideRemoval.FEEDS_NEXT_WRITE:
        // Nothing is written or queued: the admin's value stays until the feed's next write of the fact, which meets no override now.
        break;
      case AdminOverrideRemoval.WRITES_UNSTATED_VALUE:
        // The removal's own write, in the admin's name; a feed that states the fact then writes its value by the queued sync.
        await fact.write(override, consequence.valueBecomes, { kind: 'ADMIN', userId: admin.userId, note: override.note }, at);
        if (consequence.syncQueued) {
          const { returns } = feedOf(fact, override);
          if (returns.by !== AdminOverrideFeedReturn.EVENT_SYNC) throw new Error(`Admin override ${override.id} of ${override.fact} has no event sync to queue.`);
          await this.deps.sync.syncSportEvent(returns.sportEventIdOf(override), returns.syncKinds, admin.userId, admin.email);
        }
        break;
      case AdminOverrideRemoval.RECALCULATES:
        // Calculated once the override has closed, under the scope lock the removal took, so the calculation's value meets no standing override.
        await recalculationOf(fact, override).recalculate(override, at);
        break;
    }
    await this.deps.findings.resolveOfOverrideByAdmin(ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, override.id, admin.userId);
    this.deps.logger?.info({ adminOverrideId: override.id, fact: override.fact, kind: override.kind, removal: consequence.removal, userId: admin.userId }, 'A root admin removed an override');
    // A cleared fill and a written value changed the value now; a synced correction's, or one left to the feed's next write, changes when the feed writes it, which queues its Re-settle then.
    const changedNow = consequence.removal !== AdminOverrideRemoval.SYNCS_FEED && consequence.removal !== AdminOverrideRemoval.FEEDS_NEXT_WRITE;
    return resultOf(override, consequence, changedNow ? await this.queuedResettleOf(consequence.automaticResettle) : null);
  }

  /**
   * Keeps a correction over the feed's value held against it: that value is recorded as the one
   * decided against, so the sync stays quiet until the feed sends another. Its disagreement
   * finding resolves. 404 ADMIN_OVERRIDE_NOT_FOUND; 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED unless
   * it is an open correction the feed disagrees with.
   */
  async keep(overrideId: string, admin: { userId: string; note: string }): Promise<AdminOverrideActionResult> {
    const { override, consequence } = await this.offered(overrideId, ProviderSyncFindingAction.KEEP_OVERRIDE);
    const kept = await this.deps.overrides.keepOverFeed(override.id, { keptByUserId: admin.userId, keptAt: this.deps.now(), keptNote: admin.note, keptAgainstFeedValue: consequence.keptAgainst });
    if (!kept) throw notOffered(override, ProviderSyncFindingAction.KEEP_OVERRIDE);
    await this.deps.findings.resolveOfOverrideByAdmin(ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, override.id, admin.userId);
    this.deps.logger?.info({ adminOverrideId: override.id, fact: override.fact, userId: admin.userId }, 'A root admin kept a correction over the feed');
    return resultOf(override, consequence, null);
  }

  /**
   * Puts back the value of a fill the feed replaced, as a correction with the admin's note: the
   * value is written through the fact's owner and a new override opens, so the feed's value is
   * held out from then on. The replaced-fill finding resolves. 404 ADMIN_OVERRIDE_NOT_FOUND; 409
   * ADMIN_OVERRIDE_ACTION_NOT_OFFERED unless it is a replaced fill of a fact an admin may correct,
   * its finding is open, nothing stands on the value now and the value differs from the fact's.
   */
  async putBack(overrideId: string, admin: { userId: string; note: string }): Promise<AdminOverrideActionResult> {
    const { override, consequence } = await this.offered(overrideId, ProviderSyncFindingAction.PUT_VALUE_BACK);
    const at = this.deps.now();
    await storedFactAccessOf(this.deps.facts, override).write(override, consequence.valueBecomes, { kind: 'ADMIN', userId: admin.userId, note: admin.note }, at);
    const opened = await this.deps.overrides.open({ subject: adminOverrideKeyOf(override), kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.userId, enteredAt: at, note: admin.note });
    await this.deps.findings.resolveOfOverrideByAdmin(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, override.id, admin.userId);
    this.deps.logger?.info({ adminOverrideId: override.id, openedAdminOverrideId: opened.id, fact: override.fact, userId: admin.userId }, 'A root admin put a replaced fill\'s value back as a correction');
    return resultOf(override, consequence, await this.queuedResettleOf(consequence.automaticResettle));
  }

  /**
   * Acknowledges that the feed replaced a fill: the finding resolves in the admin's name and the
   * feed's value stays. 404 ADMIN_OVERRIDE_NOT_FOUND; 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED unless
   * the override is a replaced fill whose finding is open.
   */
  async acknowledge(overrideId: string, admin: { userId: string }): Promise<AdminOverrideActionResult> {
    const { override, consequence } = await this.offered(overrideId, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL);
    await this.deps.findings.resolveOfOverrideByAdmin(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, override.id, admin.userId);
    this.deps.logger?.info({ adminOverrideId: override.id, fact: override.fact, userId: admin.userId }, 'A root admin acknowledged a replaced fill');
    return resultOf(override, consequence, null);
  }

  private async require(overrideId: string): Promise<AdminOverrideRecord> {
    const override = await this.deps.overrides.find(overrideId);
    if (override === null) throw new AdminOverrideError(`Admin override ${overrideId} was not found.`, 'ADMIN_OVERRIDE_NOT_FOUND', 404);
    return override;
  }

  /** The override with the consequence of the action, refused when the override does not offer it now. */
  private async offered<Action extends AdminOverrideAction>(overrideId: string, action: Action): Promise<{ override: AdminOverrideRecord; value: AdminOverrideStoredValue | null; consequence: Extract<AdminOverrideConsequence, { action: Action }> }> {
    // Every action takes its fact's scope lock first, once, here (#3501): a feed's write step of the
    // same scope waits for the action, or the action for it. The override is read again under the
    // lock, so what the action decides on is what that write step left.
    const located = await this.require(overrideId);
    await lockScopeOfFacts(this.deps.scopeLocks, [located.fact], located.where);
    const override = await this.require(overrideId);
    const state = await storedFactAccessOf(this.deps.facts, override).read(override);
    const { consequences, yearClosed } = await this.consequencesOf(override, state);
    const consequence = consequences.find((each): each is Extract<AdminOverrideConsequence, { action: Action }> => each.action === action);
    if (consequence === undefined && yearClosed && VALUE_CHANGING_ACTIONS.has(action)) {
      throw new AdminOverrideError(`Admin override ${override.id} is on a result every contest of its settled slot keeps for a championship year its league closed: its value is no longer changed.`, 'ADMIN_OVERRIDE_YEAR_CLOSED', 409);
    }
    if (consequence === undefined) throw notOffered(override, action);
    return { override, value: state.value, consequence };
  }

  /**
   * How removing the override brings the feed's value back (#3502; rules/domain-model-conventions-rules.md
   * §17 *A fed value and an admin's override* item 4): the one answer the read offers Remove with
   * and `remove()` takes. A value a calculation writes (a tier, a price, #3287) is calculated again
   * for the row, whatever the override's kind. A fill's value is cleared. A correction's comes back by the event's sync
   * while a Sync now of every sync that writes the fact would run (`IngestionService.eventSyncCheckOf`,
   * the one answer Sync now refuses by: the window, the provider running here, the event's id
   * there); otherwise by writing the feed's value the correction held out, as the
   * value of the provider the event's sync of the fact reads. A correction holding out no feed value
   * of a fact with an unstated value writes that value now (#3510; `valueRemovalWrites`, the answer
   * an entry of it is refused by), and queues the sync too while it would run; so does one of a fact
   * its sync never moves back on its own (`syncLeavesCorrectedValue`, #3284), whatever it held out. Null where the event
   * can no longer be synced and nothing is written: Remove is then not offered.
   */
  private async removalOf(override: AdminOverrideRecord, automaticResettle: AutomaticResettle | null): Promise<AdminOverrideRemovalConsequence | null> {
    const action = ProviderSyncFindingAction.REMOVE_OVERRIDE;
    const { afterRemoval } = storedFactAccessOf(this.deps.facts, override);
    // A calculated value is calculated again, a fill's or a correction's alike: the calculation runs here (#3287).
    if (afterRemoval.kind === 'RECALCULATES') return { action, removal: AdminOverrideRemoval.RECALCULATES, automaticResettle };
    if (override.kind === AdminOverrideKind.FILL) return { action, removal: AdminOverrideRemoval.CLEARS_VALUE, automaticResettle };
    // A fact no feed writes back (a Season's stated schedule, #2644) is only ever a fill, cleared above.
    if (afterRemoval.kind === 'CLEARS') return null;
    const { returns } = afterRemoval;
    let providerCode: ProviderCode | null;
    switch (returns.by) {
      case AdminOverrideFeedReturn.EVENT_SYNC: {
        const sportEventId = returns.sportEventIdOf(override);
        const event = await this.deps.events.findSyncState(sportEventId);
        if (event === null) return null;
        // The one answer Sync now refuses by (#3502): the window, the provider running here and the event's id there.
        const syncs = (await this.deps.sync.eventSyncCheckOf({ ...event, id: sportEventId }, returns.syncKinds)).runs;
        // A fact its sync never moves back on its own (a cancelled game, #3284) is put back only with
        // the sync to follow: it goes back to its unstated value, and the sync writes the feed's from there.
        if (afterRemoval.syncLeavesCorrectedValue && !syncs) return null;
        // Nothing held out: a fact the row always holds goes back to its unstated value (#3510).
        const unstated = afterRemoval.syncLeavesCorrectedValue ? afterRemoval.unstatedValue : override.heldFeedValue === null ? valueRemovalWrites(STORED_AS_IS, override, afterRemoval.unstatedValue) : null;
        if (unstated !== null) return { action, removal: AdminOverrideRemoval.WRITES_UNSTATED_VALUE, valueBecomes: unstated, syncQueued: syncs, automaticResettle };
        if (syncs) return { action, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: override.heldFeedValue, automaticResettle };
        providerCode = eventFeedRef(event, returns.syncKinds[0])?.providerCode ?? null;
        break;
      }
      case AdminOverrideFeedReturn.LEAGUE_EVENTS_SYNC: {
        // An event's own fact (#3285): the value the correction held out is written now where one is
        // held; otherwise the league's events sync of the event's Season is queued, while one can run.
        const sync = await returns.syncOf(override);
        if (sync === null) return null;
        if ((override.heldFeedValue === null || override.heldFeedValueAt === null) && sync.runs) {
          return { action, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: null, automaticResettle };
        }
        providerCode = sync.providerCode;
        break;
      }
      case AdminOverrideFeedReturn.NEXT_FEED_WRITE:
        // No run can be queued for the fact (#3285): the held value is written now, or the feed's next write brings it.
        providerCode = await returns.selectedProviderOf(override);
        if (providerCode !== null && (override.heldFeedValue === null || override.heldFeedValueAt === null)) {
          return { action, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle };
        }
        break;
    }
    if (override.heldFeedValue === null || override.heldFeedValueAt === null || providerCode === null) return null;
    return { action, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: override.heldFeedValue, feedValueAt: override.heldFeedValueAt, providerCode, automaticResettle };
  }

  /**
   * The automatic Re-settle a change the action wrote left waiting (#3346): the slot's queued
   * Re-settle, read after the write. None where the change reached no settled contest.
   */
  private queuedResettleOf(automaticResettle: AutomaticResettle | null): Promise<QueuedResettle | null> {
    return automaticResettle === null ? Promise.resolve(null) : this.deps.resettles.queuedResettleOf(automaticResettle.seasonSlotId);
  }

  /**
   * Every action the override offers now, each with what it would do: the one list the read sends
   * and each action is checked against. Which actions, and whether a closed championship year
   * refuses a change of the value (#3346), is the one rule the Findings rows share
   * (`AdminOverrideOffers.offeredOf`, #3349); an action that changes the value names the automatic
   * Re-settle that follows.
   */
  private async consequencesOf(override: AdminOverrideRecord, { value, settledSlot }: AdminOverrideFactState<AdminOverrideStoredValue>): Promise<OfferedActions> {
    const fact = storedFactAccessOf(this.deps.facts, override);
    // A replaced fill offers something only while nobody has answered its finding yet.
    const fillReplacedOpen = isReplacedFill(override) && await this.deps.findings.overrideHasOpenFinding(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, override.id);
    // The settled slot is read from the bracket the read already holds.
    const offer = (await this.deps.offers.offeredOf([{ override, value, fillReplacedOpen, settledSlot }])).get(override.id);
    if (offer === undefined) return { consequences: [], yearClosed: false };
    // What a change of the value is followed by, read once for whichever changing action is offered.
    const changes = offer.settledSlot !== null && offer.actions.some((action) => VALUE_CHANGING_ACTIONS.has(action));
    const automaticResettle = changes && offer.settledSlot !== null ? (await this.deps.resettles.automaticResettleOf(offer.settledSlot)).automaticResettle : null;
    const removal = offer.actions.includes(ProviderSyncFindingAction.REMOVE_OVERRIDE) ? await this.removalOf(override, automaticResettle) : null;
    const consequences = offer.actions.flatMap((action): AdminOverrideConsequence[] => {
      switch (action) {
        case ProviderSyncFindingAction.REMOVE_OVERRIDE:
          return removal === null ? [] : [removal];
        case ProviderSyncFindingAction.KEEP_OVERRIDE:
          return override.heldFeedValue === null ? [] : [{ action, keptAgainst: fact.recoded(override, override.heldFeedValue) }];
        case ProviderSyncFindingAction.PUT_VALUE_BACK:
          return override.closedValue === null ? [] : [{ action, valueBecomes: override.closedValue, replaces: value, automaticResettle }];
        case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
          return [{ action }];
      }
    });
    return { consequences, yearClosed: offer.yearClosed };
  }
}

/** A stored value read as it is stored: the codec `valueRemovalWrites` reads a held value with when the caller works in stored form. */
const STORED_AS_IS = { fromStored: (stored: AdminOverrideStoredValue) => stored };

/** The fact's feed write-back, which every correction's fact has: a removal that needs it and finds none is a broken wiring, not a refusal. */
function feedOf<Fact extends AdminOverrideFact>(fact: StoredFactAccess<Fact>, override: AdminOverrideRecord): AdminOverrideFeedAccess<AdminOverrideStoredValue, Fact> {
  if (fact.afterRemoval.kind !== 'FEED') throw new Error(`Admin override ${override.id} is a correction of ${override.fact}, which no feed writes back.`);
  return fact.afterRemoval;
}

/** The fact's calculation, which a removal that recalculates was offered by: none is a broken wiring, not a refusal. */
function recalculationOf<Fact extends AdminOverrideFact>(fact: StoredFactAccess<Fact>, override: AdminOverrideRecord): Extract<StoredFactAccess<Fact>['afterRemoval'], { kind: 'RECALCULATES' }> {
  if (fact.afterRemoval.kind !== 'RECALCULATES') throw new Error(`Admin override ${override.id} of ${override.fact} was removed as calculated, which no calculation writes.`);
  return fact.afterRemoval;
}

function notOffered(override: AdminOverrideRecord, action: AdminOverrideAction): AdminOverrideError {
  return new AdminOverrideError(`Admin override ${override.id} does not offer ${action} now.`, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', 409);
}

/** The event whose sync brings a removed correction's feed value back: only an event's fact is synced back, so any other place is a mistake. */
function resultOf(override: AdminOverrideRecord, consequence: AdminOverrideConsequence, resettleQueued: QueuedResettle | null): AdminOverrideActionResult {
  return { adminOverrideId: override.id, fact: override.fact, where: override.where, consequence, resettleQueued };
}
