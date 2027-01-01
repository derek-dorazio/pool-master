/**
 * The one decision of every automatic write of a fact a root admin may also enter (#3281; rules/
 * domain-model-conventions-rules.md §17 *A fed value and an admin's override*, the case table S1
 * to S10). A fill of a fact written once (`heldOnceFilled`, #3898) closes when the feed agrees and is
 * otherwise held as a correction is. Pure: the fact's writer reads the standing overrides of its batch once, asks this for
 * each value, writes or leaves the value as told, and hands `effect` to its own write so the
 * override changes in the same transaction.
 */

import { AdminOverrideCloseReason, AdminOverrideKind, AdminOverrideStatus, ProviderSyncFindingKind, type AdminOverrideSyncEffect, type OverrideFindingKind, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { AdminOverridePolicy, type AdminOverrideFactPolicy } from './fact-policies';

/** What the automatic writer does with the incoming value. */
export const AutoWriteDecision = {
  /** No override stands in the way: write as the writer always does. */
  WRITE: 'WRITE',
  /** The admin's value stands: the incoming value is not written. */
  KEEP_ENTRY: 'KEEP_ENTRY',
  /** The incoming value replaces the admin's, and the override closes. */
  CLOSE_ENTRY_AND_WRITE: 'CLOSE_ENTRY_AND_WRITE',
  /** The incoming value is the stored one: nothing to write, and the override closes. */
  CLOSE_ENTRY_AGREED: 'CLOSE_ENTRY_AGREED',
} as const;
export type AutoWriteDecision = (typeof AutoWriteDecision)[keyof typeof AutoWriteDecision];

/** What the kept or replaced entry asks of the findings list: the finding it raises. */
export const AutoWriteFlag = {
  /** The feed differs from a correction nobody has ruled on (S6, S7, S10): raise or bump its warning. */
  FEED_DISAGREES: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE,
  /** The feed's different value replaced a fill (S3): raise its warning. */
  FILL_REPLACED: ProviderSyncFindingKind.ADMIN_FILL_REPLACED,
} as const satisfies Record<string, OverrideFindingKind>;
export type AutoWriteFlag = (typeof AutoWriteFlag)[keyof typeof AutoWriteFlag];

/** An override the findings list hears about after a write, and why. */
export interface AdminOverrideFlagRaise {
  overrideId: string;
  flag: AutoWriteFlag;
}

export interface AutoWriteOutcome {
  decision: AutoWriteDecision;
  /** What the write does to the standing override; null when it leaves it as it is, or none stands. */
  effect: AdminOverrideSyncEffect | null;
  flag: AutoWriteFlag | null;
}

const WRITE: AutoWriteOutcome = { decision: AutoWriteDecision.WRITE, effect: null, flag: null };
const KEEP_UNTOUCHED: AutoWriteOutcome = { decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: null };

/**
 * Decides one automatic write: `stored` is the fact's value now (the admin's, while an override
 * stands), `incoming` what the automatic writer would write (null when it states none this run).
 * The fact's one equality compares the incoming value with the stored one and with the value a
 * root admin kept theirs over.
 */
export function decideAutoWrite<Value>(
  fact: AdminOverrideFactPolicy<Value>,
  standing: StandingAdminOverride | null,
  stored: Value | null,
  incoming: Value | null,
): AutoWriteOutcome {
  if (standing === null || fact.policy === AdminOverridePolicy.FEED_ONLY) return WRITE;
  if (incoming === null) return KEEP_UNTOUCHED;
  const agrees = stored !== null && fact.equal(incoming, stored);

  // A fill of a fact written once (#3898) gives way only to a feed that agrees with it: a differing value is left out and flagged.
  if (standing.kind === AdminOverrideKind.FILL && (fact.heldOnceFilled !== true || agrees)) {
    // Less than a full value (a day with no time) leaves the fill standing.
    if (!fact.isFull(incoming)) return KEEP_UNTOUCHED;
    const close = { overrideId: standing.id, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED } as const;
    if (agrees) return { decision: AutoWriteDecision.CLOSE_ENTRY_AGREED, effect: { ...close, closedValue: null }, flag: null };
    return {
      decision: AutoWriteDecision.CLOSE_ENTRY_AND_WRITE,
      effect: { ...close, closedValue: stored === null ? null : fact.toStored(stored) },
      flag: AutoWriteFlag.FILL_REPLACED,
    };
  }

  if (agrees) {
    return { decision: AutoWriteDecision.CLOSE_ENTRY_AGREED, effect: { overrideId: standing.id, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: null }, flag: null };
  }
  // A held fill keeps no feed value (a fill holds none, the database's own check): the feed's differing value is left out and flagged.
  if (standing.kind === AdminOverrideKind.FILL) return { decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: AutoWriteFlag.FEED_DISAGREES };
  // The correction holds the feed's differing value out. One a root admin already kept theirs
  // over stays quiet; a new one puts the kept override back to OPEN, flagged.
  const ruledOn = standing.status === AdminOverrideStatus.KEPT_OVER_FEED
    && standing.keptAgainstFeedValue !== null
    && fact.equal(incoming, fact.fromStored(standing.keptAgainstFeedValue, standing.id));
  const reopens = standing.status === AdminOverrideStatus.KEPT_OVER_FEED && !ruledOn;
  // A run that repeats the value already held has nothing to record on the override.
  const alreadyHeld = standing.heldFeedValue !== null && fact.equal(incoming, fact.fromStored(standing.heldFeedValue, standing.id));
  return {
    decision: AutoWriteDecision.KEEP_ENTRY,
    effect: alreadyHeld && !reopens ? null : { overrideId: standing.id, effect: 'HOLD', heldFeedValue: fact.toStored(incoming), reopens },
    flag: ruledOn ? null : AutoWriteFlag.FEED_DISAGREES,
  };
}
