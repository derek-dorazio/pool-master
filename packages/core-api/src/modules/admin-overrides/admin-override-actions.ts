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
import type { AdminOverrideRepository, ListedStandingAdminOverride, SlotStatusState } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import {
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  adminOverrideKeyOf,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  isLocationOf,
  type AdminOverrideConsequence,
  type AdminOverrideLocation,
  type AdminOverrideRecord,
  type AdminOverrideSubject,
  type AdminOverrideStoredValue,
  type AutomaticResettle,
  type EventSyncKind,
  type FactSource,
  type QueuedResettle,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { IngestionService } from '../ingestion/ingestion-service';
import type { SlotResettleService } from '../events/slot-resettle-service';
import { ADMIN_OVERRIDE_FACT_POLICIES, type AdminOverridePolicy, type AdminOverrideFactPolicy, type AdminOverrideFactValues } from './fact-policies';
import { isReplacedFill, VALUE_CHANGING_ACTIONS, type AdminOverrideOffers } from './admin-override-offers';

class AdminOverrideError extends Error {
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

/** Where an override's value is: its id and its location. */
export type AdminOverrideWhere = Pick<AdminOverrideRecord, 'id' | 'where'>;

/** An override's location of one kind of subject. */
type LocationOf<Subject extends AdminOverrideSubject> = Extract<AdminOverrideLocation, { subject: Subject }>;

/** An override whose location is known to be of one kind of subject: what a fact's access is handed. */
export type AdminOverrideAt<Override extends AdminOverrideWhere, Subject extends AdminOverrideSubject> = Override & { where: LocationOf<Subject> };

/**
 * One fact's reads for many overrides at once, each a fixed number of statements however many: what
 * the read of an override and the Findings page's offered actions (#3349) both ask, built from the
 * repositories alone. Typed by the fact's subject, like its access.
 */
export interface AdminOverrideFactReads<Value, Subject extends AdminOverrideSubject> {
  /** What the fact holds now on each override's row, by override id (null for none): one read for them all, however many. */
  readValues(overrides: readonly AdminOverrideAt<AdminOverrideWhere, Subject>[]): Promise<ReadonlyMap<string, Value | null>>;
  /**
   * The settled slot a change to each override's value now leaves behind, which then settles again
   * by itself (#3060), by override id: null where no contest has settled on it.
   */
  settledSlotsOf(overrides: readonly AdminOverrideAt<AdminOverrideWhere, Subject>[]): Promise<ReadonlyMap<string, SlotStatusState | null>>;
}

/**
 * One fact's value on the row an override is keyed by, read and written through the fact's own
 * owner. Typed by the fact's subject: the dispatcher narrows each override's location once, so an
 * access never checks which ids it was given.
 */
export interface AdminOverrideFactAccess<Value, Subject extends AdminOverrideSubject> extends AdminOverrideFactReads<Value, Subject> {
  /** The fact as it is now, in one read of its owner's rows. */
  read(override: AdminOverrideAt<AdminOverrideRecord, Subject>): Promise<AdminOverrideFactState<Value>>;
  /** Writes the value in the admin's name through the fact's owner writer, null clearing it. */
  write(override: AdminOverrideAt<AdminOverrideRecord, Subject>, value: Value | null, source: AdminSource, at: Date): Promise<void>;
  /** The event syncs that write this fact from the feed: what a removed correction queues. None for a fact no event sync writes: its feed's next run writes it. */
  syncKinds: readonly EventSyncKind[];
}

/** The subject of each fact, as its access is typed by. */
type SubjectOfFact<Fact extends AdminOverrideFact> = (typeof ADMIN_OVERRIDE_FACT_SUBJECTS)[Fact];

/** Every enterable fact's reads, exhaustively: a new fact does not compile without them. */
export type AdminOverrideFactReadsByFact = { readonly [Fact in AdminOverrideFact]: AdminOverrideFactReads<AdminOverrideFactValues[Fact], SubjectOfFact<Fact>> };

/** Every enterable fact's value access, exhaustively: a new fact does not compile without one. */
export type AdminOverrideFactAccesses = { readonly [Fact in AdminOverrideFact]: AdminOverrideFactAccess<AdminOverrideFactValues[Fact], SubjectOfFact<Fact>> };

/** A fact's policy and reads with its value in stored form, so one code path serves every fact. */
export interface StoredFactReads {
  policy: AdminOverridePolicy;
  /** Whether two stored values of the override are the same value, by the fact's one equality. */
  equal(override: Pick<AdminOverrideRecord, 'id'>, a: AdminOverrideStoredValue, b: AdminOverrideStoredValue): boolean;
  readValues(overrides: readonly AdminOverrideWhere[]): Promise<ReadonlyMap<string, AdminOverrideStoredValue | null>>;
  settledSlotsOf(overrides: readonly AdminOverrideWhere[]): Promise<ReadonlyMap<string, SlotStatusState | null>>;
}

/** Every fact's stored-form reads, exhaustively. */
export type StoredFactReadsByFact = { readonly [Fact in AdminOverrideFact]: StoredFactReads };

/** A fact's policy and access with its value in stored form, so one code path serves every fact. */
export interface StoredFactAccess extends StoredFactReads {
  /** A stored value of the override read and written again through the fact's codec: what one value column hands another. */
  recoded(override: AdminOverrideRecord, stored: AdminOverrideStoredValue): AdminOverrideStoredValue;
  read(override: AdminOverrideRecord): Promise<AdminOverrideFactState<AdminOverrideStoredValue>>;
  write(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null, source: AdminSource, at: Date): Promise<void>;
  syncKinds: readonly EventSyncKind[];
}

/**
 * Narrows an override's location to its fact's subject: the one place it is narrowed. An override of
 * the fact keyed by another kind of row is a broken row (the database pairs each fact with its key),
 * never a skip.
 */
function narrowedTo<Subject extends AdminOverrideSubject>(subject: Subject) {
  return <Override extends AdminOverrideWhere>(override: Override): AdminOverrideAt<Override, Subject> => {
    const { where } = override;
    if (!isLocationOf(where, subject)) throw new Error(`Admin override ${override.id} is keyed by a ${where.subject}, where its fact is keyed by a ${subject}.`);
    return { ...override, where };
  };
}

/** Joins one fact's policy to its reads through the fact's codec, narrowing each override to the fact's subject. */
function storedFactRead<Value, Subject extends AdminOverrideSubject>(policy: AdminOverrideFactPolicy<Value>, subject: Subject, reads: AdminOverrideFactReads<Value, Subject>): StoredFactReads {
  const at = narrowedTo(subject);
  return {
    policy: policy.policy,
    equal: (override, a, b) => policy.equal(policy.fromStored(a, override.id), policy.fromStored(b, override.id)),
    readValues: async (overrides) => new Map([...await reads.readValues(overrides.map(at))].map(([id, value]) => [id, value === null ? null : policy.toStored(value)] as const)),
    settledSlotsOf: (overrides) => reads.settledSlotsOf(overrides.map(at)),
  };
}

/** Joins one fact's policy to its access through the fact's codec, narrowing each override to the fact's subject. */
function storedFactAccess<Value, Subject extends AdminOverrideSubject>(policy: AdminOverrideFactPolicy<Value>, subject: Subject, access: AdminOverrideFactAccess<Value, Subject>): StoredFactAccess {
  const at = narrowedTo(subject);
  return {
    ...storedFactRead(policy, subject, access),
    recoded: (override, stored) => policy.toStored(policy.fromStored(stored, override.id)),
    read: async (override) => {
      const { value, settledSlot } = await access.read(at(override));
      return { value: value === null ? null : policy.toStored(value), settledSlot };
    },
    write: (override, value, source, when) => access.write(at(override), value === null ? null : policy.fromStored(value, override.id), source, when),
    syncKinds: access.syncKinds,
  };
}

/** Every fact's reads joined to its policy and subject: one line per fact, so each pairing is checked by the compiler. */
export function storedFactReads(reads: AdminOverrideFactReadsByFact): StoredFactReadsByFact {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_KICKOFF], reads[AdminOverrideFact.GAME_KICKOFF]),
    [AdminOverrideFact.GAME_PERIOD_SCORES]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_PERIOD_SCORES], reads[AdminOverrideFact.GAME_PERIOD_SCORES]),
    [AdminOverrideFact.GAME_SIDE_SCORE]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_SIDE_SCORE], reads[AdminOverrideFact.GAME_SIDE_SCORE]),
    [AdminOverrideFact.FIELD_ROW_RANKING]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_RANKING], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_RANKING], reads[AdminOverrideFact.FIELD_ROW_RANKING]),
    [AdminOverrideFact.FIELD_ROW_SEED]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_SEED], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_SEED], reads[AdminOverrideFact.FIELD_ROW_SEED]),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], reads[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]),
    [AdminOverrideFact.FIELD_ROW_STATUS]: storedFactRead(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_STATUS], reads[AdminOverrideFact.FIELD_ROW_STATUS]),
  };
}

/** Every fact's access joined to its policy and subject: one line per fact, so each pairing is checked by the compiler. */
export function storedFactAccesses(accesses: AdminOverrideFactAccesses): AdminOverrideActionsDeps['facts'] {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_KICKOFF], accesses[AdminOverrideFact.GAME_KICKOFF]),
    [AdminOverrideFact.GAME_PERIOD_SCORES]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_PERIOD_SCORES], accesses[AdminOverrideFact.GAME_PERIOD_SCORES]),
    [AdminOverrideFact.GAME_SIDE_SCORE]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_SIDE_SCORE], accesses[AdminOverrideFact.GAME_SIDE_SCORE]),
    [AdminOverrideFact.FIELD_ROW_RANKING]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_RANKING], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_RANKING], accesses[AdminOverrideFact.FIELD_ROW_RANKING]),
    [AdminOverrideFact.FIELD_ROW_SEED]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_SEED], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_SEED], accesses[AdminOverrideFact.FIELD_ROW_SEED]),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]),
    [AdminOverrideFact.FIELD_ROW_STATUS]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_STATUS], accesses[AdminOverrideFact.FIELD_ROW_STATUS]),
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

/** What an action answers: the override it acted on, its event to re-read by, and what it did. */
export interface AdminOverrideActionResult {
  adminOverrideId: string;
  fact: AdminOverrideFact;
  sportEventId: string;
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
  facts: { readonly [Fact in AdminOverrideFact]: StoredFactAccess };
  findings: Pick<ProviderSyncFindingService, 'resolveOfOverrideByAdmin' | 'overrideHasOpenFinding'>;
  /** Which actions the override offers now: the one rule the Findings rows share (#3349). */
  offers: Pick<AdminOverrideOffers, 'offeredOf'>;
  /** A root admin's Sync now on the override's event: how a removed correction brings the feed's value back. */
  sync: Pick<IngestionService, 'syncSportEvent'>;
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
    const state = await this.deps.facts[override.fact].read(override);
    return { override, value: state.value, ...await this.consequencesOf(override, state) };
  }

  /**
   * Every standing override in every league, oldest entry first, each with what its fact holds now
   * (#3283): what a root admin holds by hand. The overrides in one read, then each fact's values in
   * one read of its owner's rows, however many overrides.
   */
  async listStanding(): Promise<StandingAdminOverrideView[]> {
    const standing = await this.deps.overrides.standingOverrides();
    const values = new Map<string, AdminOverrideStoredValue | null>();
    for (const fact of Object.values(AdminOverrideFact)) {
      const ofFact = standing.filter((override) => override.fact === fact);
      if (ofFact.length > 0) for (const [id, value] of await this.deps.facts[fact].readValues(ofFact)) values.set(id, value);
    }
    return standing.map((override) => ({ override, value: values.get(override.id) ?? null }));
  }

  /**
   * Removes a standing override (R1, R2): a fill's value is cleared, and the feed's next run
   * writes whatever it states; a correction's value stays until the feed's sync, queued here as a root admin's
   * Sync now, writes the feed's. The override closes as released, carrying what it held, and its
   * open disagreement finding resolves. 404 ADMIN_OVERRIDE_NOT_FOUND; 409
   * ADMIN_OVERRIDE_ACTION_NOT_OFFERED for an override that no longer stands; Sync now's own
   * refusals for a correction on an event that cannot be synced.
   */
  async remove(overrideId: string, admin: { userId: string; email: string }): Promise<AdminOverrideActionResult> {
    const { override, value, consequence } = await this.offered(overrideId, ProviderSyncFindingAction.REMOVE_OVERRIDE);
    const at = this.deps.now();
    const closed = await this.deps.overrides.closeByAdmin(override.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.userId, closedAt: at, closedValue: value });
    if (!closed) throw notOffered(override, ProviderSyncFindingAction.REMOVE_OVERRIDE);
    const fact = this.deps.facts[override.fact];
    if (consequence.clearsValue) {
      await fact.write(override, null, { kind: 'ADMIN', userId: admin.userId, note: override.note }, at);
    } else if (fact.syncKinds.length > 0) {
      await this.deps.sync.syncSportEvent(override.where.sportEventId, fact.syncKinds, admin.userId, admin.email);
    }
    await this.deps.findings.resolveOfOverrideByAdmin(ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, override.id, admin.userId);
    this.deps.logger?.info({ adminOverrideId: override.id, fact: override.fact, kind: override.kind, userId: admin.userId }, 'A root admin removed an override');
    // A cleared fill changed the value now; a correction's value changes when the feed's sync writes it, which queues its Re-settle then.
    return resultOf(override, consequence, consequence.clearsValue ? await this.queuedResettleOf(consequence.automaticResettle) : null);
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
    await this.deps.facts[override.fact].write(override, consequence.valueBecomes, { kind: 'ADMIN', userId: admin.userId, note: admin.note }, at);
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
    const override = await this.require(overrideId);
    const state = await this.deps.facts[override.fact].read(override);
    const { consequences, yearClosed } = await this.consequencesOf(override, state);
    const consequence = consequences.find((each): each is Extract<AdminOverrideConsequence, { action: Action }> => each.action === action);
    if (consequence === undefined && yearClosed && VALUE_CHANGING_ACTIONS.has(action)) {
      throw new AdminOverrideError(`Admin override ${override.id} is on a result every contest of its settled slot keeps for a championship year its league closed: its value is no longer changed.`, 'ADMIN_OVERRIDE_YEAR_CLOSED', 409);
    }
    if (consequence === undefined) throw notOffered(override, action);
    return { override, value: state.value, consequence };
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
    const fact = this.deps.facts[override.fact];
    // A replaced fill offers something only while nobody has answered its finding yet.
    const fillReplacedOpen = isReplacedFill(override) && await this.deps.findings.overrideHasOpenFinding(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, override.id);
    // The settled slot is read from the bracket the read already holds.
    const offer = (await this.deps.offers.offeredOf([{ override, value, fillReplacedOpen, settledSlot }])).get(override.id);
    if (offer === undefined) return { consequences: [], yearClosed: false };
    // What a change of the value is followed by, read once for whichever changing action is offered.
    const changes = offer.settledSlot !== null && offer.actions.some((action) => VALUE_CHANGING_ACTIONS.has(action));
    const automaticResettle = changes && offer.settledSlot !== null ? (await this.deps.resettles.automaticResettleOf(offer.settledSlot)).automaticResettle : null;
    const consequences = offer.actions.flatMap((action): AdminOverrideConsequence[] => {
      switch (action) {
        case ProviderSyncFindingAction.REMOVE_OVERRIDE: {
          const isFill = override.kind === AdminOverrideKind.FILL;
          return [{ action, clearsValue: isFill, feedValue: isFill ? null : override.heldFeedValue, automaticResettle }];
        }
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

function notOffered(override: AdminOverrideRecord, action: AdminOverrideAction): AdminOverrideError {
  return new AdminOverrideError(`Admin override ${override.id} does not offer ${action} now.`, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', 409);
}

function resultOf(override: AdminOverrideRecord, consequence: AdminOverrideConsequence, resettleQueued: QueuedResettle | null): AdminOverrideActionResult {
  return { adminOverrideId: override.id, fact: override.fact, sportEventId: override.where.sportEventId, consequence, resettleQueued };
}
