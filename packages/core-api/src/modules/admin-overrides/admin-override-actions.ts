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
import type { AdminOverrideRepository, ListedStandingAdminOverride } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import {
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  adminOverrideKeyOf,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  isLocationOf,
  type AdminOverrideLocation,
  type AdminOverrideRecord,
  type AdminOverrideSubject,
  type AdminOverrideStoredValue,
  type EventSyncKind,
  type FactSource,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { IngestionService } from '../ingestion/ingestion-service';
import { ADMIN_OVERRIDE_FACT_POLICIES, AdminOverridePolicy, type AdminOverrideFactPolicy, type AdminOverrideFactValues } from './fact-policies';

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
  /** Whether a change to the value now leaves settled contests behind, so its slot is settled again. Asked only for an action that changes the value. */
  resettles: () => Promise<boolean>;
}

/** Where an override's value is: its id and its location. */
export type AdminOverrideWhere = Pick<AdminOverrideRecord, 'id' | 'where'>;

/** An override's location of one kind of subject. */
type LocationOf<Subject extends AdminOverrideSubject> = Extract<AdminOverrideLocation, { subject: Subject }>;

/** An override whose location is known to be of one kind of subject: what a fact's access is handed. */
export type AdminOverrideAt<Override extends AdminOverrideWhere, Subject extends AdminOverrideSubject> = Override & { where: LocationOf<Subject> };

/**
 * One fact's value on the row an override is keyed by, read and written through the fact's own
 * owner. Typed by the fact's subject: the dispatcher narrows each override's location once, so an
 * access never checks which ids it was given.
 */
export interface AdminOverrideFactAccess<Value, Subject extends AdminOverrideSubject> {
  /** The fact as it is now, in one read of its owner's rows. */
  read(override: AdminOverrideAt<AdminOverrideRecord, Subject>): Promise<AdminOverrideFactState<Value>>;
  /** What the fact holds now on each override's row, by override id (null for none): one read for them all, however many. */
  readValues(overrides: readonly AdminOverrideAt<AdminOverrideWhere, Subject>[]): Promise<ReadonlyMap<string, Value | null>>;
  /** Writes the value in the admin's name through the fact's owner writer, null clearing it. */
  write(override: AdminOverrideAt<AdminOverrideRecord, Subject>, value: Value | null, source: AdminSource, at: Date): Promise<void>;
  /** The event syncs that write this fact from the feed: what a removed correction queues. None for a fact no event sync writes: its feed's next run writes it. */
  syncKinds: readonly EventSyncKind[];
}

/** The subject of each fact, as its access is typed by. */
type SubjectOfFact<Fact extends AdminOverrideFact> = (typeof ADMIN_OVERRIDE_FACT_SUBJECTS)[Fact];

/** Every enterable fact's value access, exhaustively: a new fact does not compile without one. */
export type AdminOverrideFactAccesses = { readonly [Fact in AdminOverrideFact]: AdminOverrideFactAccess<AdminOverrideFactValues[Fact], SubjectOfFact<Fact>> };

/** A fact's policy and access with its value in stored form, so one code path serves every fact. */
export interface StoredFactAccess {
  policy: AdminOverridePolicy;
  /** Whether two stored values of the override are the same value, by the fact's one equality. */
  equal(override: AdminOverrideRecord, a: AdminOverrideStoredValue, b: AdminOverrideStoredValue): boolean;
  /** A stored value of the override read and written again through the fact's codec: what one value column hands another. */
  recoded(override: AdminOverrideRecord, stored: AdminOverrideStoredValue): AdminOverrideStoredValue;
  read(override: AdminOverrideRecord): Promise<AdminOverrideFactState<AdminOverrideStoredValue>>;
  readValues(overrides: readonly AdminOverrideWhere[]): Promise<ReadonlyMap<string, AdminOverrideStoredValue | null>>;
  write(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null, source: AdminSource, at: Date): Promise<void>;
  syncKinds: readonly EventSyncKind[];
}

/**
 * Joins one fact's policy to its access through the fact's codec, and narrows each override's
 * location to the fact's subject: the one place it is narrowed. An override of the fact keyed by
 * another kind of row is a broken row (the database pairs each fact with its key), never a skip.
 */
function storedFactAccess<Value, Subject extends AdminOverrideSubject>(policy: AdminOverrideFactPolicy<Value>, subject: Subject, access: AdminOverrideFactAccess<Value, Subject>): StoredFactAccess {
  const at = <Override extends AdminOverrideWhere>(override: Override): AdminOverrideAt<Override, Subject> => {
    const { where } = override;
    if (!isLocationOf(where, subject)) throw new Error(`Admin override ${override.id} is keyed by a ${where.subject}, where its fact is keyed by a ${subject}.`);
    return { ...override, where };
  };
  return {
    policy: policy.policy,
    equal: (override, a, b) => policy.equal(policy.fromStored(a, override.id), policy.fromStored(b, override.id)),
    recoded: (override, stored) => policy.toStored(policy.fromStored(stored, override.id)),
    read: async (override) => {
      const { value, resettles } = await access.read(at(override));
      return { value: value === null ? null : policy.toStored(value), resettles };
    },
    readValues: async (overrides) => new Map([...await access.readValues(overrides.map(at))].map(([id, value]) => [id, value === null ? null : policy.toStored(value)] as const)),
    write: (override, value, source, when) => access.write(at(override), value === null ? null : policy.fromStored(value, override.id), source, when),
    syncKinds: access.syncKinds,
  };
}

/** Every fact's access joined to its policy and subject: one line per fact, so each pairing is checked by the compiler. */
export function storedFactAccesses(accesses: AdminOverrideFactAccesses): AdminOverrideActionsDeps['facts'] {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_KICKOFF], accesses[AdminOverrideFact.GAME_KICKOFF]),
    [AdminOverrideFact.GAME_PERIOD_SCORES]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.GAME_PERIOD_SCORES], accesses[AdminOverrideFact.GAME_PERIOD_SCORES]),
    [AdminOverrideFact.FIELD_ROW_RANKING]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_RANKING], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_RANKING], accesses[AdminOverrideFact.FIELD_ROW_RANKING]),
    [AdminOverrideFact.FIELD_ROW_SEED]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_SEED], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_SEED], accesses[AdminOverrideFact.FIELD_ROW_SEED]),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]),
    [AdminOverrideFact.FIELD_ROW_STATUS]: storedFactAccess(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS], ADMIN_OVERRIDE_FACT_SUBJECTS[AdminOverrideFact.FIELD_ROW_STATUS], accesses[AdminOverrideFact.FIELD_ROW_STATUS]),
  };
}

/** What an action on an override does, by the action's own code. Values are in the fact's stored form. */
export type AdminOverrideConsequence =
  | {
    action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE;
    /** A removed fill clears the value. A removed correction leaves it for the feed's next sync, queued at once. */
    clearsValue: boolean;
    /** What the feed last said against a correction; null for a fill, and where no sync has held a value out. */
    feedValue: AdminOverrideStoredValue | null;
    resettles: boolean;
  }
  | { action: typeof ProviderSyncFindingAction.KEEP_OVERRIDE; keptAgainst: AdminOverrideStoredValue }
  | { action: typeof ProviderSyncFindingAction.PUT_VALUE_BACK; valueBecomes: AdminOverrideStoredValue; replaces: AdminOverrideStoredValue | null; resettles: boolean }
  | { action: typeof ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL };

export type AdminOverrideAction = AdminOverrideConsequence['action'];

/** An override as its screen reads it: the row, what its fact holds now, and what each action offered now would do. */
export interface AdminOverrideView {
  override: AdminOverrideRecord;
  /** What the fact holds now, in stored form; null for none. */
  value: AdminOverrideStoredValue | null;
  consequences: AdminOverrideConsequence[];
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
}

export interface AdminOverrideActionsDeps {
  overrides: Pick<AdminOverrideRepository, 'find' | 'standingOverride' | 'standingOverrides' | 'open' | 'keepOverFeed' | 'closeByAdmin'>;
  facts: { readonly [Fact in AdminOverrideFact]: StoredFactAccess };
  findings: Pick<ProviderSyncFindingService, 'resolveOfOverrideByAdmin' | 'overrideHasOpenFinding'>;
  /** A root admin's Sync now on the override's event: how a removed correction brings the feed's value back. */
  sync: Pick<IngestionService, 'syncSportEvent'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class AdminOverrideActions {
  constructor(private readonly deps: AdminOverrideActionsDeps) {}

  /** The override, its fact's value now and each action it offers now with its consequence. 404 ADMIN_OVERRIDE_NOT_FOUND. */
  async get(overrideId: string): Promise<AdminOverrideView> {
    const override = await this.require(overrideId);
    const state = await this.deps.facts[override.fact].read(override);
    return { override, value: state.value, consequences: await this.consequencesOf(override, state) };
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
    return resultOf(override, consequence);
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
    return resultOf(override, consequence);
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
    return resultOf(override, consequence);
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
    return resultOf(override, consequence);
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
    const consequence = (await this.consequencesOf(override, state)).find((each): each is Extract<AdminOverrideConsequence, { action: Action }> => each.action === action);
    if (consequence === undefined) throw notOffered(override, action);
    return { override, value: state.value, consequence };
  }

  /** Every action the override offers now, each with what it would do: the one list the read sends and each action is checked against. */
  private async consequencesOf(override: AdminOverrideRecord, { value, resettles }: AdminOverrideFactState<AdminOverrideStoredValue>): Promise<AdminOverrideConsequence[]> {
    const fact = this.deps.facts[override.fact];
    if (override.status !== AdminOverrideStatus.CLOSED) {
      const isFill = override.kind === AdminOverrideKind.FILL;
      const consequences: AdminOverrideConsequence[] = [{
        action: ProviderSyncFindingAction.REMOVE_OVERRIDE,
        clearsValue: isFill,
        feedValue: isFill ? null : override.heldFeedValue,
        resettles: await resettles(),
      }];
      if (!isFill && override.status === AdminOverrideStatus.OPEN && override.heldFeedValue !== null) {
        consequences.push({ action: ProviderSyncFindingAction.KEEP_OVERRIDE, keptAgainst: fact.recoded(override, override.heldFeedValue) });
      }
      return consequences;
    }
    // A closed override offers something only while it is a fill the feed replaced and nobody has answered that yet.
    if (override.closeReason !== AdminOverrideCloseReason.FEED_STATED || override.closedValue === null) return [];
    if (!await this.deps.findings.overrideHasOpenFinding(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, override.id)) return [];
    const consequences: AdminOverrideConsequence[] = [];
    const differs = value === null || !fact.equal(override, override.closedValue, value);
    if (fact.policy === AdminOverridePolicy.CORRECT && differs && await this.deps.overrides.standingOverride(adminOverrideKeyOf(override)) === null) {
      consequences.push({ action: ProviderSyncFindingAction.PUT_VALUE_BACK, valueBecomes: override.closedValue, replaces: value, resettles: await resettles() });
    }
    consequences.push({ action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL });
    return consequences;
  }
}

function notOffered(override: AdminOverrideRecord, action: AdminOverrideAction): AdminOverrideError {
  return new AdminOverrideError(`Admin override ${override.id} does not offer ${action} now.`, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', 409);
}

function resultOf(override: AdminOverrideRecord, consequence: AdminOverrideConsequence): AdminOverrideActionResult {
  return { adminOverrideId: override.id, fact: override.fact, sportEventId: override.where.sportEventId, consequence };
}
