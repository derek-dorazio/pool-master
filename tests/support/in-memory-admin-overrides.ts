/**
 * A root admin's overrides of Event Field rows and of their tier and price in a slot's set, kept in
 * memory (#3286, #3287): what the field and tier services read standing and record entries through,
 * for unit tests of the hand writes and of the calculation that keeps them.
 */
import type { AdminOverrideAdminClose, AdminOverrideEntry, AdminOverrideRepository, ScopeLocks, StandingTierPlacement } from '@poolmaster/shared/db';
import {
  AdminOverrideFact as AdminOverrideFactValue,
  AdminOverrideLockScope as AdminOverrideLockScopeValue,
  AdminOverrideStatus,
  AdminOverrideSubject as AdminOverrideSubjectValue,
  type AdminOverrideCloseReason,
  type AdminOverrideFact,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type AdminOverrideStoredValue,
  type AdminOverrideSubject,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { factAt } from './standing-overrides';

type FieldRowOverrides = Pick<ScopeLocks, 'lock'> & Pick<
  AdminOverrideRepository,
  | 'standingOverridesForFieldRows' | 'standingOverridesOn' | 'standingOverride' | 'standingOverridesToWrite' | 'standingOverridesOnValuationsOf' | 'standingTierPlacementsIn'
  | 'open' | 'openMany' | 'closeByAdmin' | 'closeManyByAdmin'
>;

/** Where a valuation stands: its event, field row, event slot and Season slot, and the key of the tier it is in now (null for none). */
export interface ValuationPlace { sportEventId: string; sportEventParticipantId: string; sportEventSlotId: string; seasonSlotId: string; tierKey: string | null }

export class InMemoryFieldRowOverrides implements FieldRowOverrides {
  /** Every override opened, standing first and closed after, in the order opened. */
  readonly rows: StandingAdminOverride[] = [];
  readonly closed: Array<{ id: string; reason: AdminOverrideCloseReason; closedValue: AdminOverrideStoredValue | null }> = [];

  /**
   * `eventOf` names the event a field row is on: where an override of it stands; `valuationOf` where
   * a valuation stands, for an override of its tier or price.
   */
  constructor(
    private readonly eventOf: (sportEventParticipantId: string) => string,
    private readonly valuationOf: (valuationId: string) => ValuationPlace = (valuationId) => { throw new Error(`No valuation ${valuationId} in this test.`); },
  ) {}

  /** Each scope locked, in order: an entry takes its event's lock before it reads (#3501). */
  readonly locked: AdminOverrideScope[] = [];

  async lock(scope: AdminOverrideScope): Promise<void> {
    this.locked.push(scope);
  }

  async standingOverridesForFieldRows(sportEventParticipantIds: readonly string[], facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    return this.rows.filter((row) => sportEventParticipantIds.includes(row.subjectId) && facts.includes(row.fact));
  }

  async standingOverridesOn(subject: AdminOverrideSubject, subjectIds: readonly string[]): Promise<StandingAdminOverride[]> {
    return this.rows.filter((row) => row.where.subject === subject && subjectIds.includes(row.subjectId));
  }

  async standingOverridesToWrite(scope: AdminOverrideScope, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    // Field rows and their valuations are only ever in an event's scope.
    if (scope.kind !== AdminOverrideLockScopeValue.SPORT_EVENT) return [];
    return this.rows.filter((row) => 'sportEventId' in row.where && row.where.sportEventId === scope.sportEventId && facts.includes(row.fact));
  }

  async standingOverridesOnValuationsOf(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<StandingAdminOverride[]> {
    return this.rows.filter((row) => row.where.subject === AdminOverrideSubjectValue.SLOT_VALUATION && row.where.sportEventId === sportEventId && sportEventParticipantIds.includes(row.where.sportEventParticipantId));
  }

  async standingTierPlacementsIn(sportEventId: string, sportEventSlotId: string): Promise<StandingTierPlacement[]> {
    return this.rows.flatMap((row) => {
      if (row.fact !== AdminOverrideFactValue.SLOT_VALUATION_TIER) return [];
      // Where the valuation is now: its tier moves with the writes after the override opened.
      const place = this.valuationOf(row.where.valuationId);
      return place.sportEventId === sportEventId && place.sportEventSlotId === sportEventSlotId && place.tierKey !== null
        ? [{ overrideId: row.id, sportEventParticipantId: place.sportEventParticipantId, tierKey: place.tierKey }]
        : [];
    });
  }

  async standingOverride(subject: AdminOverrideKey): Promise<StandingAdminOverride | null> {
    return this.rows.find((row) => row.fact === subject.fact && row.subjectId === subject.subjectId) ?? null;
  }

  async open(entry: AdminOverrideEntry): Promise<StandingAdminOverride> {
    const { subject } = entry;
    const opened: StandingAdminOverride = {
      id: `override-${String(this.rows.length + this.closed.length + 1)}`,
      ...this.placeOf(subject.fact, subject.subjectId),
      kind: entry.kind,
      status: AdminOverrideStatus.OPEN,
      subjectId: subject.subjectId,
      enteredByUserId: entry.enteredByUserId,
      enteredAt: entry.enteredAt,
      note: entry.note,
      keptAgainstFeedValue: null,
      heldFeedValue: null,
      heldFeedValueAt: null,
    };
    this.rows.push(opened);
    return opened;
  }

  async openMany(entries: readonly AdminOverrideEntry[]): Promise<void> {
    for (const entry of entries) await this.open(entry);
  }

  async closeManyByAdmin(closes: ReadonlyArray<{ overrideId: string; close: AdminOverrideAdminClose }>): Promise<string[]> {
    const closed: string[] = [];
    for (const { overrideId, close } of closes) if (await this.closeByAdmin(overrideId, close)) closed.push(overrideId);
    return closed;
  }

  /** A fact's location: on its field row, or on the valuation its subject id names. */
  private placeOf(fact: AdminOverrideFact, subjectId: string) {
    if (fact === AdminOverrideFactValue.SLOT_VALUATION_TIER || fact === AdminOverrideFactValue.SLOT_VALUATION_PRICE) {
      const { sportEventId, sportEventParticipantId, seasonSlotId } = this.valuationOf(subjectId);
      return factAt(fact, { sportEventId, sportEventParticipantId, seasonSlotId, valuationId: subjectId });
    }
    return factAt(fact, { sportEventId: this.eventOf(subjectId), sportEventParticipantId: subjectId });
  }

  async closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean> {
    const index = this.rows.findIndex((row) => row.id === overrideId);
    if (index === -1) return false;
    this.rows.splice(index, 1);
    this.closed.push({ id: overrideId, reason: close.reason, closedValue: close.closedValue });
    return true;
  }
}
