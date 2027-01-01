/**
 * What a field sync writes on a field row against the root admin overrides that stand on it (#3286;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): each of the
 * row's ranking, seed, odds and status is decided by `decideAutoWrite`, the one decision of every
 * automatic write of an enterable fact. A value the feed does not state this run changes nothing.
 * The standing overrides are read once per field write, by the writer; this collects what the
 * write does to them, which the write's own command carries (`enterableFacts.overrideEffects`), the
 * flags the findings list hears about after it, and the run's change rows for them.
 */
import { ADMIN_OVERRIDE_FACT_POLICIES, type AdminOverrideFactPolicy } from '../../admin-overrides/fact-policies';
import { decideAutoWrite, type AdminOverrideFlagRaise, type AutoWriteOutcome } from '../../admin-overrides/decide-auto-write';
import { FIELD_ROW_NUMBER_COLUMNS, FIELD_ROW_NUMBER_FACTS } from '../../events/field-row-facts';
import { OVERRIDE_DISPOSITIONS, type SyncWriteDetailRow } from '../core/sync-write-diagnostics';
import {
  AdminOverrideFact,
  SyncWriteSubject,
  type AdminOverrideSyncEffect,
  type ProviderCode,
  type SportEventParticipantStatus,
  type StandingAdminOverride,
  AutoWriteDecision,
} from '@poolmaster/shared/domain';
import type { FedFieldRow, FedFieldValues } from '@poolmaster/shared/db';

const STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS];

/** What the feed states of one row this run: null for a value it does not state. */
export interface FedFieldRowValues {
  ranking: number | null;
  seedNumber: number | null;
  oddsToWin: number | null;
  status: SportEventParticipantStatus | null;
}

/** The standing overrides of one field write's rows, and what the write does to them. */
export class FieldRowOverrides {
  readonly effects: AdminOverrideSyncEffect[] = [];
  readonly flags: AdminOverrideFlagRaise[] = [];
  readonly rows: SyncWriteDetailRow[] = [];

  /**
   * `standing`: the standing overrides of the event's field rows, read once for the whole write
   * under the event's lock (`standingOverridesToWrite`, #3501).
   */
  constructor(
    private readonly standing: readonly StandingAdminOverride[],
    private readonly feed: { providerCode: ProviderCode; externalId: string },
  ) {}

  /**
   * The values the feed writes on an existing row: each value it states that no override holds out
   * and that differs from the row's. A value it does not state is left as the row holds it.
   */
  valuesOf(row: Pick<FedFieldRow, 'id' | 'status' | 'ranking' | 'seedNumber' | 'oddsToWin'>, fed: FedFieldRowValues): FedFieldValues {
    const values: FedFieldValues = {};
    for (const column of FIELD_ROW_NUMBER_COLUMNS) {
      const fact = FIELD_ROW_NUMBER_FACTS[column];
      const incoming = fed[column];
      if (incoming === null) continue;
      const stored = row[column];
      if (writes(this.decide(row.id, fact, ADMIN_OVERRIDE_FACT_POLICIES[fact], stored, incoming, column), stored, incoming)) values[column] = incoming;
    }
    if (fed.status !== null && this.writesStatus(row, fed.status)) values.status = fed.status;
    return values;
  }

  /** Whether the feed's status is written on the row: decided against the row's standing status override. */
  writesStatus(row: Pick<FedFieldRow, 'id' | 'status'>, incoming: SportEventParticipantStatus): boolean {
    return writes(this.decide(row.id, AdminOverrideFact.FIELD_ROW_STATUS, STATUS, row.status, incoming, 'status'), row.status, incoming);
  }

  /** The decision for one fed value of one row, its effect and flag kept, and a change row when an override stands on it. */
  private decide<Value>(rowId: string, fact: AdminOverrideFact, policy: AdminOverrideFactPolicy<Value>, stored: Value | null, incoming: Value, column: string): AutoWriteOutcome {
    const standing = this.standing.find((override) => override.fact === fact && override.subjectId === rowId) ?? null;
    const outcome = decideAutoWrite(policy, standing, stored, incoming);
    if (outcome.effect !== null) this.effects.push(outcome.effect);
    if (standing !== null && outcome.flag !== null) this.flags.push({ overrideId: standing.id, flag: outcome.flag });
    if (standing !== null) {
      this.rows.push({
        adminOverrideId: standing.id,
        entityType: SyncWriteSubject.ADMIN_OVERRIDE,
        providerCode: this.feed.providerCode,
        externalId: this.feed.externalId,
        internalId: rowId,
        before: { [column]: stored },
        after: { [column]: incoming },
        disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
      });
    }
    return outcome;
  }

  /** The overrides the write closed: their open disagreement findings resolve. */
  closedOverrideIds(): string[] {
    return this.effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : []));
  }
}

/** Whether a decided value is written: replacing an entry, or with none standing a value that differs from the row's. */
function writes<Value>(outcome: AutoWriteOutcome, stored: Value | null, incoming: Value): boolean {
  if (outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE) return true;
  return outcome.decision === AutoWriteDecision.WRITE && stored !== incoming;
}
