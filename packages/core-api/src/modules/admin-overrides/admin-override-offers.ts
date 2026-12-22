/**
 * Which actions a root admin override offers now (#3281, #3349): the one rule, for the override's
 * own read and every action on it (`AdminOverrideActions`) and for the rows of the Findings page
 * (`ProviderSyncFindingService`), so a finding row never offers what the override's read refuses.
 * It holds the whole rule, the closed championship year that refuses a change of the value
 * included (#3346); what each action would do is the override read's
 * (`AdminOverrideActions.consequencesOf`). Many overrides are answered in a fixed number of reads,
 * each fact's through its own reads, so a new fact does not compile until it has them.
 */

import type { AdminOverrideRepository, ContestResettleRepository, SlotStatusState } from '@poolmaster/shared/db';
import {
  adminOverrideSubjectOf,
  AdminOverrideCloseReason,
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
import { yearClosedSlotsOf } from '../events/slot-resettle-service';
import type { AdminOverrideAction, StoredFactReadsByFact } from './admin-override-actions';
import { ADMIN_OVERRIDE_FACT_POLICIES, AdminOverridePolicy } from './fact-policies';

/** One override to answer for: the row, what its fact holds now, and whether its replaced-fill finding is open. */
export interface OverrideOfferInput {
  override: AdminOverrideRecord;
  /** What the fact holds now, in stored form; null for none. Read only for a replaced fill of a fact an admin may correct. */
  value: AdminOverrideStoredValue | null;
  /** Whether its ADMIN_FILL_REPLACED finding is open: a replaced fill offers anything only while it is. */
  fillReplacedOpen: boolean;
  /**
   * The settled slot a change to its value leaves behind, where the caller already read what to
   * answer it by (the override's own read, `AdminOverrideFactState.settledSlot`, by the same rule);
   * otherwise the fact's `settledSlotsOf` answers it, with the other rows of its fact.
   */
  settledSlot?: () => Promise<SlotStatusState | null>;
}

/** What one override offers now. */
export interface OverrideOffer {
  /** The actions it offers now, in the order to offer them. */
  actions: AdminOverrideAction[];
  /**
   * Whether a change to its value is refused because every contest its settled slot reaches is in
   * a championship year its league closed (#3346): it then offers no action that changes the value.
   */
  yearClosed: boolean;
  /** The settled slot a change to its value leaves behind; null where none is, or no offered action changes the value. */
  settledSlot: SlotStatusState | null;
}

export interface AdminOverrideOffersDeps {
  overrides: Pick<AdminOverrideRepository, 'findByIds' | 'standingOverridesOf'>;
  /** Each fact's reads in stored form, exhaustively. */
  facts: StoredFactReadsByFact;
  /** The Re-settle candidates of settled slots: whether a closed year refuses a change (`yearClosedSlotsOf`). */
  resettles: Pick<ContestResettleRepository, 'countCandidatesOfSlots'>;
}

/** The actions that change the override's value: refused in a closed championship year (#3346). */
export const VALUE_CHANGING_ACTIONS: ReadonlySet<AdminOverrideAction> = new Set([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.PUT_VALUE_BACK]);

/** The overrides grouped by fact, each fact that has any once. */
function byFact<Row>(rows: readonly Row[], overrideOf: (row: Row) => AdminOverrideRecord): Map<AdminOverrideRecord['fact'], Row[]> {
  const grouped = new Map<AdminOverrideRecord['fact'], Row[]>();
  for (const row of rows) grouped.set(overrideOf(row).fact, [...grouped.get(overrideOf(row).fact) ?? [], row]);
  return grouped;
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
   * What each override offers now, by override id, its actions in the order to offer them: a
   * standing override its removal, and keeping while it is an open correction the feed disagrees
   * with; a fill the feed replaced, while its finding is open, Put back (only for a fact an admin
   * may correct, while nothing stands on the value and the value differs) and Acknowledge. An action
   * that changes the value is left out when its settled slot's year is closed (#3346). A fixed
   * number of reads however many: the standing overrides of the replaced fills' subjects in one, the
   * settled slots in a few per fact asked, and the closed years in a few.
   */
  async offeredOf(rows: readonly OverrideOfferInput[]): Promise<ReadonlyMap<string, OverrideOffer>> {
    const putBackAsked = rows.filter(({ override, value, fillReplacedOpen }) => fillReplacedOpen && asksValue(override) && !this.sameAsReplaced(override, value));
    const standing = putBackAsked.length === 0 ? [] : await this.deps.overrides.standingOverridesOf(putBackAsked.map(({ override }) => adminOverrideSubjectOf(override)));
    const isStanding = (override: AdminOverrideRecord) => standing.some((each) => each.fact === override.fact && each.subjectId === adminOverrideSubjectOf(override).subjectId);
    const offered = rows.map(({ override, value, fillReplacedOpen, settledSlot }) => ({ override, settledSlot, actions: this.actionsOf(override, value, fillReplacedOpen, isStanding) }));
    // The settled slot of each override offering a change of its value, one fact at a time, and whether its year is closed.
    const changing = offered.filter(({ actions }) => actions.some((action) => VALUE_CHANGING_ACTIONS.has(action)));
    const settled = new Map<string, SlotStatusState | null>();
    for (const { override, settledSlot } of changing) if (settledSlot !== undefined) settled.set(override.id, await settledSlot());
    for (const [fact, ofFact] of byFact(changing.filter(({ settledSlot }) => settledSlot === undefined), ({ override }) => override)) {
      for (const [id, slot] of await this.deps.facts[fact].settledSlotsOf(ofFact.map(({ override }) => override))) settled.set(id, slot);
    }
    const slots = [...settled.values()].filter((slot): slot is SlotStatusState => slot !== null);
    const closed = await yearClosedSlotsOf(this.deps.resettles, slots.filter((slot, index) => slots.findIndex((each) => each.seasonSlotId === slot.seasonSlotId) === index));
    return new Map(offered.map(({ override, actions }): [string, OverrideOffer] => {
      const settledSlot = settled.get(override.id) ?? null;
      const yearClosed = settledSlot !== null && closed.has(settledSlot.seasonSlotId);
      return [override.id, { actions: yearClosed ? actions.filter((action) => !VALUE_CHANGING_ACTIONS.has(action)) : actions, yearClosed, settledSlot }];
    }));
  }

  /** The actions the override offers now before its year is asked, in the order to offer them. */
  private actionsOf(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null, fillReplacedOpen: boolean, isStanding: (override: AdminOverrideRecord) => boolean): AdminOverrideAction[] {
    if (override.status !== AdminOverrideStatus.CLOSED) {
      const keeps = override.kind === AdminOverrideKind.CORRECTION && override.status === AdminOverrideStatus.OPEN && override.heldFeedValue !== null;
      return keeps ? [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE] : [ProviderSyncFindingAction.REMOVE_OVERRIDE];
    }
    if (!isReplacedFill(override) || !fillReplacedOpen) return [];
    const putsBack = asksValue(override) && !this.sameAsReplaced(override, value) && !isStanding(override);
    return putsBack ? [ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL] : [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL];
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
    const overrides = await this.deps.overrides.findByIds([...new Set(aboutOverrides.flatMap((finding) => (finding.adminOverride === null ? [] : [finding.adminOverride.id])))]);
    const values = await this.valuesOf(overrides.filter(asksValue));
    const openReplaced = new Set(aboutOverrides.filter((finding) => finding.kind === ProviderSyncFindingKind.ADMIN_FILL_REPLACED).flatMap((finding) => (finding.adminOverride === null ? [] : [finding.adminOverride.id])));
    const offered = await this.offeredOf(overrides.map((override) => ({ override, value: values.get(override.id) ?? null, fillReplacedOpen: openReplaced.has(override.id) })));
    return new Map(findings.map((finding): [string, ProviderSyncFindingAction[]] => {
      const ofKind = providerSyncFindingActions(finding);
      if (finding.adminOverride === null || finding.status !== ProviderSyncFindingStatus.OPEN) return [finding.id, ofKind];
      const offers: readonly ProviderSyncFindingAction[] = offered.get(finding.adminOverride.id)?.actions ?? [];
      return [finding.id, ofKind.filter((action) => offers.includes(action))];
    }));
  }

  /** Whether what the fact holds now is the value the fill held: then there is nothing to put back. */
  private sameAsReplaced(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null): boolean {
    if (!isReplacedFill(override) || value === null) return false;
    return this.deps.facts[override.fact].equal(override, override.closedValue, value);
  }

  /** What each override's fact holds now, in stored form, by override id: one read per fact among them. */
  private async valuesOf(overrides: readonly AdminOverrideRecord[]): Promise<ReadonlyMap<string, AdminOverrideStoredValue | null>> {
    const stored = new Map<string, AdminOverrideStoredValue | null>();
    for (const [fact, ofFact] of byFact(overrides, (override) => override)) {
      for (const [id, value] of await this.deps.facts[fact].readValues(ofFact)) stored.set(id, value);
    }
    return stored;
  }
}
