/**
 * The one decision of every automatic write of a fact a root admin may also enter (#3281; rules/
 * domain-model-conventions-rules.md §17 *A fed value and an admin's override*, the case table S1
 * to S10). A fill of a fact written once (`heldOnceFilled`, #3898) closes when the feed agrees and is
 * otherwise held as a correction is. Pure: the fact's writer reads the standing overrides of its batch once, asks this for
 * each value, writes or leaves the value as told, and hands `effect` to its own write so the
 * override changes in the same transaction.
 */

import { AdminOverrideCloseReason, AdminOverrideKind, AdminOverrideStatus, type AdminOverrideSyncEffect, type StandingAdminOverride, AdminOverridePolicy, AutoWriteDecision, AutoWriteFlag } from '@poolmaster/shared/domain';
import { type AdminOverrideFactPolicy } from './fact-policies';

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
