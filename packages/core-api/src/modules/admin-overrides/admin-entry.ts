/**
 * A root admin's entry of a fact a feed also writes (#3281; rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*, the case table A1 to A6): the one decision of what
 * the entry is, and the one recorder of its override row. The fact's own writer saves the value;
 * the decision, the value and the row belong to one unit of work.
 */

import type { AdminOverrideRepository, ScopeLocks } from '@poolmaster/shared/db';
import {
  AdminOverrideCloseReason,
  AdminOverrideKind,
  type AdminOverrideFact,
  type AdminOverrideStoredValue,
  type AdminOverrideKey,
  type FactSource,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';
import { AdminOverridePolicy, type AdminOverrideFactPolicy } from './fact-policies';
import { lockScopeOfFacts, type AdminOverrideScopeAtOf, type AdminOverrideScopeLock } from './scope-locks';

/** Why an admin's entry is refused. */
export const AdminEntryRefusal = {
  /** The value entered is the one the fact already holds: the feed's, or the standing override's (A3). */
  SAME_VALUE: 'SAME_VALUE',
  /** The feed states the full value of a fact an admin may only fill in (A4), or of one no admin writes. */
  FEED_STATES_IT: 'FEED_STATES_IT',
  /**
   * The value entered is the one removing the standing override would write (#3510,
   * `valueRemovalWrites`): the feed's value it holds out, else the fact's unstated value. The way
   * back is Remove, so no second override stacks on the first.
   */
  REMOVE_TO_RESTORE: 'REMOVE_TO_RESTORE',
} as const;
export type AdminEntryRefusal = (typeof AdminEntryRefusal)[keyof typeof AdminEntryRefusal];

export type AdminEntryDecision =
  | { refused: AdminEntryRefusal }
  | {
    refused: null;
    /** A fill where the feed stated none or less than a full value; a correction where it stated one. */
    kind: AdminOverrideKind;
    /** The standing override the entry replaces (A5); null when none stands. */
    supersedes: StandingAdminOverride | null;
    /** What the fact held before the entry, in its stored form: the feed's value a correction replaces, or the superseded entry's. */
    replaced: AdminOverrideStoredValue | null;
  };

/** The error each refusal answers, by one caller: a new refusal does not compile until every caller names its own. */
export type AdminEntryRefusalErrors = { readonly [Refusal in AdminEntryRefusal]: () => Error };

/** The error a refused entry answers, from the caller's own table of every refusal. */
export function refusalError(refusal: AdminEntryRefusal, errors: AdminEntryRefusalErrors): Error {
  return errors[refusal]();
}

/**
 * What removing a standing override would write (#3510; rules/domain-model-conventions-rules.md §17
 * *A fed value and an admin's override*): the feed's value the override holds out when it holds
 * one, otherwise the fact's unstated value (`AdminOverrideFeedAccess.unstatedValue`), and null for
 * a fact that can be empty, which a removal leaves to the feed. The one answer the Remove offer and
 * the refusal of an entry of that value share; `codec` reads the held value in the caller's form.
 */
export function valueRemovalWrites<Value>(codec: Pick<AdminOverrideFactPolicy<Value>, 'fromStored'>, standing: Pick<StandingAdminOverride, 'id' | 'heldFeedValue'>, unstated: Value | null): Value | null {
  return standing.heldFeedValue === null ? unstated : codec.fromStored(standing.heldFeedValue, standing.id);
}

/**
 * Decides an admin's entry of one value: `stored` is what the fact holds now, the feed's unless an
 * override stands; `unstated` the fact's unstated value, null for a fact that can be empty. Pure,
 * and the same for every fact.
 */
export function decideAdminEntry<Value>(fact: AdminOverrideFactPolicy<Value>, standing: StandingAdminOverride | null, stored: Value | null, entered: Value, unstated: Value | null): AdminEntryDecision {
  if (stored !== null && fact.equal(entered, stored)) return { refused: AdminEntryRefusal.SAME_VALUE };
  const restored = standing === null ? null : valueRemovalWrites(fact, standing, unstated);
  if (restored !== null && fact.equal(entered, restored)) return { refused: AdminEntryRefusal.REMOVE_TO_RESTORE };
  const offer = entryOfferOf(fact, standing, stored);
  if (offer.refused !== null) return { refused: offer.refused };
  return { refused: null, kind: offer.kind, supersedes: standing, replaced: stored === null ? null : fact.toStored(stored) };
}

/** Whether an entry of the fact can be made at all, before any value is entered, and the kind it would be (#3894). */
export type AdminEntryOffer =
  | { refused: typeof AdminEntryRefusal.FEED_STATES_IT }
  | { refused: null; kind: AdminOverrideKind };

/**
 * Whether a root admin may enter the fact now, whatever value they enter (#3894): the part of
 * `decideAdminEntry` no value decides, which it calls, so what a read offers and what the write
 * refuses are one answer. A newer entry on a fact an admin already holds keeps its kind; with
 * none standing, a fact the feed states in full is a correction, or refused where an admin may
 * only fill it in or never write it. The refusals of one value (the same value, the one Remove
 * restores) are the write's alone.
 */
export function entryOfferOf<Value>(fact: Pick<AdminOverrideFactPolicy<Value>, 'policy' | 'isFull'>, standing: Pick<StandingAdminOverride, 'kind'> | null, stored: Value | null): AdminEntryOffer {
  // What the feed states has not changed since the standing override was entered.
  if (standing !== null) return { refused: null, kind: standing.kind };
  const fedInFull = stored !== null && fact.isFull(stored);
  if (fact.policy === AdminOverridePolicy.FEED_ONLY || (fedInFull && fact.policy === AdminOverridePolicy.FILL)) return { refused: AdminEntryRefusal.FEED_STATES_IT };
  return { refused: null, kind: fedInFull ? AdminOverrideKind.CORRECTION : AdminOverrideKind.FILL };
}

/**
 * What else a root admin's edit sends beside the correctable facts its entry takes (#3285): the one
 * rule of an edit whose facts are all sent as held. Such an edit is refused with 409
 * ADMIN_OVERRIDE_SAME_AS_FEED only when it sends nothing else; beside another field's change, the
 * held facts are left out and the edit goes on.
 */
export interface AdminEditBeside {
  /** Whether the edit also sends a field that is not one of the entry's facts. */
  sendsOtherFields: boolean;
}

/** Whether an edit whose entry changes `changedFacts` of its facts is refused as changing nothing: see `AdminEditBeside`. */
export function editChangesNothing(changedFacts: number, beside: AdminEditBeside): boolean {
  return changedFacts === 0 && !beside.sendsOtherFields;
}

export interface AdminOverrideEntriesDeps {
  overrides: Pick<AdminOverrideRepository, 'open' | 'openMany' | 'closeByAdmin' | 'closeManyByAdmin'>;
  /** The scope's lock an entry takes before it reads the fact (#3501), through the one scope-lock port (#3555). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** Whether the championship year of the event or Season an entry is on takes no change any more (#4017). */
  years: ChampionshipYearFrozenRead;
}

/** Records the override row of an entry the decision accepted, beside the value's own write. */
export class AdminOverrideEntries {
  constructor(private readonly deps: AdminOverrideEntriesDeps) {}

  /**
   * Takes the lock of the scope the entered facts share (#3501), first, before the entry reads what
   * the facts hold or which override stands on them: a feed's write step of the same scope waits for
   * the entry, or the entry for it, so neither writes over what the other has not seen. Answers the
   * proof `record` asks for, which no entry can have in a championship year that takes no change:
   * 409 CHAMPIONSHIP_YEAR_CLOSED (`requireYearOpen`, #4017). A participant's own facts belong to
   * no year, so an entry of one is never refused by it.
   */
  async lockFor<Fact extends AdminOverrideFact>(facts: readonly Fact[], at: AdminOverrideScopeAtOf<Fact>): Promise<AdminOverrideScopeLock> {
    const lock = await lockScopeOfFacts(this.deps.scopeLocks, facts, at);
    if (!('participantId' in at)) await requireYearOpen(this.deps.years, at);
    return lock;
  }

  /**
   * Closes the override the entry replaces as superseded, carrying what it held, and opens the new
   * one with who, when and why. Rows are history: the replaced row is never edited again. `lock`
   * is `lockFor`'s proof, taken for the subject's fact before the entry read it (#3501).
   */
  async record(lock: AdminOverrideScopeLock, subject: AdminOverrideKey, decision: Extract<AdminEntryDecision, { refused: null }>, source: Extract<FactSource, { kind: 'ADMIN' }>, at: Date): Promise<StandingAdminOverride> {
    if (!lock.facts.includes(subject.fact)) throw new Error(`An entry of ${subject.fact} was recorded under a lock taken for ${lock.facts.join(', ')}.`);
    if (decision.supersedes !== null) {
      await this.deps.overrides.closeByAdmin(decision.supersedes.id, { reason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, closedByUserId: source.userId, closedAt: at, closedValue: decision.replaced });
    }
    return this.deps.overrides.open({ subject, kind: decision.kind, enteredByUserId: source.userId, enteredAt: at, note: source.note });
  }

  /**
   * `record` for many entries of one save (#3287: a drag-and-drop save's hand placements, with its
   * one note): the overrides they replace close as superseded, and the new ones open in one statement.
   */
  async recordMany(lock: AdminOverrideScopeLock, entries: ReadonlyArray<{ subject: AdminOverrideKey; decision: Extract<AdminEntryDecision, { refused: null }> }>, source: Extract<FactSource, { kind: 'ADMIN' }>, at: Date): Promise<void> {
    const unlocked = entries.find(({ subject }) => !lock.facts.includes(subject.fact));
    if (unlocked !== undefined) throw new Error(`An entry of ${unlocked.subject.fact} was recorded under a lock taken for ${lock.facts.join(', ')}.`);
    await this.deps.overrides.closeManyByAdmin(entries.flatMap(({ decision }) => (decision.supersedes === null
      ? []
      : [{ overrideId: decision.supersedes.id, close: { reason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, closedByUserId: source.userId, closedAt: at, closedValue: decision.replaced } }])));
    await this.deps.overrides.openMany(entries.map(({ subject, decision }) => ({ subject, kind: decision.kind, enteredByUserId: source.userId, enteredAt: at, note: source.note })));
  }
}
