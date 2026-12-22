/**
 * A root admin's overrides of Event Field rows, kept in memory (#3286): what the field service reads
 * standing and records an entry through, for unit tests of the hand writes.
 */
import type { AdminOverrideAdminClose, AdminOverrideEntry, AdminOverrideRepository, ScopeLocks } from '@poolmaster/shared/db';
import {
  AdminOverrideStatus,
  type AdminOverrideCloseReason,
  type AdminOverrideFact,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type AdminOverrideStoredValue,
  type AdminOverrideSubject,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { factAt } from './standing-overrides';

type FieldRowOverrides = Pick<ScopeLocks, 'lock'> & Pick<AdminOverrideRepository, 'standingOverridesForFieldRows' | 'standingOverridesOn' | 'standingOverride' | 'open' | 'closeByAdmin'>;

export class InMemoryFieldRowOverrides implements FieldRowOverrides {
  /** Every override opened, standing first and closed after, in the order opened. */
  readonly rows: StandingAdminOverride[] = [];
  readonly closed: Array<{ id: string; reason: AdminOverrideCloseReason; closedValue: AdminOverrideStoredValue | null }> = [];

  /** `eventOf` names the event a field row is on: where an override of it stands. */
  constructor(private readonly eventOf: (sportEventParticipantId: string) => string) {}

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

  async standingOverride(subject: AdminOverrideKey): Promise<StandingAdminOverride | null> {
    return this.rows.find((row) => row.fact === subject.fact && row.subjectId === subject.subjectId) ?? null;
  }

  async open(entry: AdminOverrideEntry): Promise<StandingAdminOverride> {
    const { subject } = entry;
    const opened: StandingAdminOverride = {
      id: `override-${String(this.rows.length + this.closed.length + 1)}`,
      ...factAt(subject.fact, { sportEventId: this.eventOf(subject.subjectId), sportEventParticipantId: subject.subjectId }),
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

  async closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean> {
    const index = this.rows.findIndex((row) => row.id === overrideId);
    if (index === -1) return false;
    this.rows.splice(index, 1);
    this.closed.push({ id: overrideId, reason: close.reason, closedValue: close.closedValue });
    return true;
  }
}
