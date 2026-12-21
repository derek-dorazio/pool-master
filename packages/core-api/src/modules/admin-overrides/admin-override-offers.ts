/**
 * Which actions a root admin override offers now (#3281, #3349): the one rule, for the override's
 * own read and every action on it (`AdminOverrideActions`) and for the rows of the Findings page
 * (`ProviderSyncFindingService`), so a finding row never offers what the override's read refuses.
 * It is the rule alone: what each action would do, and the closed championship year that refuses a
 * change of the value, are the override read's (`AdminOverrideActions.consequencesOf`), which the
 * confirm reads when it opens. Many overrides are answered in a fixed number of reads.
 */

import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import {
  adminOverrideSubjectOf,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  providerSyncFindingActions,
  type AdminOverrideRecord,
  type AdminOverrideStoredValue,
  type ProviderSyncFinding,
} from '@poolmaster/shared/domain';
import type { AdminOverrideAction, AdminOverrideValueReads } from './admin-override-actions';
import { ADMIN_OVERRIDE_FACT_POLICIES, AdminOverridePolicy, type AdminOverrideFactPolicy } from './fact-policies';

/** One override to answer for: the row, what its fact holds now, and whether its replaced-fill finding is open. */
export interface OverrideOfferInput {
  override: AdminOverrideRecord;
  /** What the fact holds now, in stored form; null for none. Read only for a replaced fill of a fact an admin may correct. */
  value: AdminOverrideStoredValue | null;
  /** Whether its ADMIN_FILL_REPLACED finding is open: a replaced fill offers anything only while it is. */
  fillReplacedOpen: boolean;
}

export interface AdminOverrideOffersDeps {
  overrides: Pick<AdminOverrideRepository, 'findMany' | 'standingOverridesOf'>;
  /** Each fact's batch value read, in the fact's own shape. */
  values: AdminOverrideValueReads;
}

/** Whether the stored values are the same value, by the fact's one equality. */
function sameStored<Value>(policy: AdminOverrideFactPolicy<Value>, overrideId: string, a: AdminOverrideStoredValue, b: AdminOverrideStoredValue): boolean {
  return policy.equal(policy.fromStored(a, overrideId), policy.fromStored(b, overrideId));
}

/** Whether a closed override is a fill the feed replaced, which offers Put back or Acknowledge while its finding is open. */
export function isReplacedFill(override: AdminOverrideRecord): override is AdminOverrideRecord & { closedValue: AdminOverrideStoredValue } {
  return override.status === AdminOverrideStatus.CLOSED && override.closeReason === AdminOverrideCloseReason.FEED_STATED && override.closedValue !== null;
}

/** Whether Put back hangs on what the fact holds now: a replaced fill of a fact an admin may correct. */
function asksValue(override: AdminOverrideRecord): boolean {
  return isReplacedFill(override) && ADMIN_OVERRIDE_FACT_POLICIES[override.fact].policy === AdminOverridePolicy.CORRECT;
}

export class AdminOverrideOffers {
  constructor(private readonly deps: AdminOverrideOffersDeps) {}

  /**
   * The actions each override offers now, by override id, in the order to offer them: a standing
   * override its removal, and keeping while it is an open correction the feed disagrees with; a fill
   * the feed replaced, while its finding is open, Put back (only for a fact an admin may correct,
   * while nothing stands on the value and the value differs) and Acknowledge. One read of the
   * standing overrides of the replaced fills' subjects, however many.
   */
  async offeredOf(rows: readonly OverrideOfferInput[]): Promise<ReadonlyMap<string, AdminOverrideAction[]>> {
    const putBackAsked = rows.filter(({ override, value, fillReplacedOpen }) => fillReplacedOpen && asksValue(override) && !this.sameAsReplaced(override, value));
    const standing = putBackAsked.length === 0 ? [] : await this.deps.overrides.standingOverridesOf(putBackAsked.map(({ override }) => adminOverrideSubjectOf(override)));
    const isStanding = (override: AdminOverrideRecord) => standing.some((each) => each.fact === override.fact && each.subjectId === adminOverrideSubjectOf(override).subjectId);
    return new Map(rows.map(({ override, value, fillReplacedOpen }): [string, AdminOverrideAction[]] => {
      if (override.status !== AdminOverrideStatus.CLOSED) {
        const keeps = override.kind === AdminOverrideKind.CORRECTION && override.status === AdminOverrideStatus.OPEN && override.heldFeedValue !== null;
        return [override.id, keeps ? [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE] : [ProviderSyncFindingAction.REMOVE_OVERRIDE]];
      }
      if (!isReplacedFill(override) || !fillReplacedOpen) return [override.id, []];
      const putsBack = asksValue(override) && !this.sameAsReplaced(override, value) && !isStanding(override);
      return [override.id, putsBack ? [ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL] : [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]];
    }));
  }

  /**
   * The actions each finding offers now, by finding id (#3349): a finding about an override offers
   * only what the override offers now (`offeredOf`), among the actions of its kind; every other
   * finding its kind's (`providerSyncFindingActions`). A fixed number of reads for a whole page: the
   * overrides in one, their facts' values in one per fact asked, the standing overrides in one.
   */
  async findingActionsOf(findings: readonly Pick<ProviderSyncFinding, 'id' | 'kind' | 'status' | 'provider' | 'adminOverride'>[]): Promise<ReadonlyMap<string, ProviderSyncFindingAction[]>> {
    const aboutOverrides = findings.filter((finding) => finding.adminOverride !== null && finding.status === ProviderSyncFindingStatus.OPEN);
    if (aboutOverrides.length === 0) return new Map(findings.map((finding) => [finding.id, providerSyncFindingActions(finding)]));
    const overrides = await this.deps.overrides.findMany([...new Set(aboutOverrides.flatMap((finding) => (finding.adminOverride === null ? [] : [finding.adminOverride.id])))]);
    const values = await this.valuesOf(overrides.filter(asksValue));
    const openReplaced = new Set(aboutOverrides.filter((finding) => finding.kind === ProviderSyncFindingKind.ADMIN_FILL_REPLACED).flatMap((finding) => (finding.adminOverride === null ? [] : [finding.adminOverride.id])));
    const offered = await this.offeredOf(overrides.map((override) => ({ override, value: values.get(override.id) ?? null, fillReplacedOpen: openReplaced.has(override.id) })));
    return new Map(findings.map((finding): [string, ProviderSyncFindingAction[]] => {
      const ofKind = providerSyncFindingActions(finding);
      if (finding.adminOverride === null || finding.status !== ProviderSyncFindingStatus.OPEN) return [finding.id, ofKind];
      const offers: readonly ProviderSyncFindingAction[] = offered.get(finding.adminOverride.id) ?? [];
      return [finding.id, ofKind.filter((action) => offers.includes(action))];
    }));
  }

  /** Whether what the fact holds now is the value the fill held: then there is nothing to put back. */
  private sameAsReplaced(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null): boolean {
    if (!isReplacedFill(override) || value === null) return false;
    return override.fact === AdminOverrideFact.GAME_KICKOFF
      ? sameStored(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF], override.id, override.closedValue, value)
      : sameStored(ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES], override.id, override.closedValue, value);
  }

  /** What each override's fact holds now, in stored form, by override id: one read per fact among them. */
  private async valuesOf(overrides: readonly AdminOverrideRecord[]): Promise<ReadonlyMap<string, AdminOverrideStoredValue | null>> {
    const kickoffs = overrides.filter((override) => override.fact === AdminOverrideFact.GAME_KICKOFF);
    const periods = overrides.filter((override) => override.fact === AdminOverrideFact.GAME_PERIOD_SCORES);
    const stored = new Map<string, AdminOverrideStoredValue | null>();
    if (kickoffs.length > 0) {
      for (const [id, value] of await this.deps.values[AdminOverrideFact.GAME_KICKOFF](kickoffs)) stored.set(id, value === null ? null : ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF].toStored(value));
    }
    if (periods.length > 0) {
      for (const [id, value] of await this.deps.values[AdminOverrideFact.GAME_PERIOD_SCORES](periods)) stored.set(id, value === null ? null : ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES].toStored(value));
    }
    return stored;
  }
}
