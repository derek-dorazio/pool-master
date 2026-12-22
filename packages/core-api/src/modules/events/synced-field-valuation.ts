import type { SportEventRepository } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SportEventTierService, SyncedFieldValuation } from './sport-event-tier-service';
import type { ValueSyncedFieldJobPayload } from './value-synced-field-job';

/** What a field sync's run reports of the tiering and pricing that followed it. */
interface FieldValuationReport {
  stats: Record<string, number>;
  warnings: Array<{ code: string; message: string }>;
}

export interface SyncedFieldValuationDeps {
  sportEvents: Pick<SportEventRepository, 'findById'>;
  tiers: Pick<SportEventTierService, 'valueSyncedField'>;
  /** Where a field no listed source orders is the event's FIELD_HAS_NO_ORDER finding (#2160). */
  findings: Pick<ProviderSyncFindingService, 'checkEvent'>;
}

/** One valuation of a synced field, or why there was none. */
export type FieldValuationOutcome =
  | SyncedFieldValuation
  | { outcome: 'SKIPPED'; reason: 'NO_EVENT' };

/** The tiers made and the participants priced by one valuation of the field. */
function valuedCount(valuation: FieldValuationOutcome): number {
  if (valuation.outcome !== 'VALUED') return 0;
  return (valuation.tiers.result === 'MADE' ? valuation.tiers.tierCount : 0)
    + (valuation.prices.result === 'MADE' ? valuation.prices.pricedCount : 0);
}

/**
 * Tiers and prices come from the feed with no typing (#1822): after each field sync writes an
 * event's field and its games, the field is tiered and priced by its sport league's profiles
 * (#1844) while the event is a draft (`SportEventTierService.valueSyncedField`), in the
 * VALUE_SYNCED_FIELD job the sync writes with the field (#1952, #3061). The auto-assign buttons and
 * the hand edits stay for corrections, and a hand edit is never overwritten.
 */
export class SyncedFieldValuationService {
  constructor(private readonly deps: SyncedFieldValuationDeps) {}

  /** Tiers and prices the event's field as it is stored now. A failure throws, so the job runs again. */
  async value(sportEventId: string): Promise<FieldValuationOutcome> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) return { outcome: 'SKIPPED', reason: 'NO_EVENT' };
    return this.deps.tiers.valueSyncedField(event);
  }

  /**
   * The VALUE_SYNCED_FIELD job: values the field, and checks the event's FIELD_HAS_NO_ORDER finding,
   * raised when no listed source orders the field and resolved once a valuation orders it; the
   * tier and price warnings stay in the job's result. A failure throws, and the runner tries
   * again (#3061). Each run reads the field as it stands and writes only what differs, so a retry
   * or a repeat changes nothing more; a run that changed nothing and has nothing to report leaves
   * no Activity row (#1865).
   */
  async run(payload: ValueSyncedFieldJobPayload): Promise<BackgroundJobAnswer> {
    const valuation = await this.value(payload.sportEventId);
    const { stats, warnings } = fieldValuationReport(valuation);
    await this.checkOrder(payload, valuation);
    const changedCount = valuedCount(valuation);
    if (changedCount === 0 && warnings.length === 0) return DISCARD_BACKGROUND_JOB;
    return { changedCount, result: { stats, warnings } };
  }

  /**
   * The event's FIELD_HAS_NO_ORDER finding: raised when no listed source orders the field, resolved
   * once one valuation orders it, or once the event is a draft with no slot left to start (#3278):
   * nothing will read its tiers, so its order no longer matters. A locked or missing event says
   * nothing of its order.
   */
  private async checkOrder(payload: ValueSyncedFieldJobPayload, valuation: FieldValuationOutcome): Promise<void> {
    const found = valuation.outcome === 'SKIPPED' && valuation.reason === 'NO_ORDER';
    const noLongerMatters = valuation.outcome === 'SKIPPED' && valuation.reason === 'NOTHING_LEFT_TO_START';
    if (!found && !noLongerMatters && valuation.outcome !== 'VALUED') return;
    const event = await this.deps.sportEvents.findById(payload.sportEventId);
    if (event === null) return;
    await this.deps.findings.checkEvent({
      kind: ProviderSyncFindingKind.FIELD_HAS_NO_ORDER,
      sportLeagueId: event.sportLeagueId,
      sportEventId: event.id,
      provider: payload.provider,
      found,
    });
  }
}

/**
 * The run's stats for one outcome, each a camel-case key the sync run screens show as words:
 * `tiersMadeFromOdds: 6` reads "Tiers Made From Odds: 6" (the tier count), `pricesMadeFromOdds: 64`
 * the participants priced; the source's word is its display label. A field no listed source orders
 * is a warning on the run, and also a FIELD_HAS_NO_ORDER finding (`SyncedFieldValuationService.run`).
 */
function fieldValuationReport(outcome: FieldValuationOutcome): FieldValuationReport {
  if (outcome.outcome === 'SKIPPED') {
    if (outcome.reason === 'NO_ORDER') {
      return { stats: {}, warnings: [{ code: 'TIERS_AND_PRICES_NOT_MADE', message: 'Tiers and prices were not made from the field: no participant has a value for any source its league\'s profiles list to put it in order.' }] };
    }
    return { stats: outcome.reason === 'LOCKED' ? { tiersAndPricesLocked: 1 } : {}, warnings: [] };
  }
  const stats: Record<string, number> = {};
  const warnings: FieldValuationReport['warnings'] = [];
  const { tiers, prices } = outcome;
  if (tiers.result === 'MADE') stats[`tiersMadeFrom${tiers.basis}`] = tiers.tierCount;
  if (tiers.result === 'UNCHANGED') stats['tiersUnchanged'] = tiers.tierCount;
  if (tiers.result === 'KEPT_AS_EDITED') {
    stats['tiersKeptAsEdited'] = 1;
    if (tiers.untiered > 0) {
      warnings.push({ code: 'FIELD_ROWS_UNTIERED', message: `${tiers.untiered} of the field have no tier: the tiers were edited by hand, so the sync leaves them for an admin to place.` });
    }
  }
  if (tiers.result === 'NO_TIERS') {
    warnings.push({ code: 'EVENT_HAS_NO_TIERS', message: 'The event has no tiers, so its field was not tiered.' });
  }
  if (prices.result === 'MADE') stats[`pricesMadeFrom${prices.basis}`] = prices.pricedCount;
  if (prices.result === 'UNCHANGED') stats['pricesUnchanged'] = prices.pricedCount;
  if (prices.result === 'KEPT_AS_EDITED') {
    stats['pricesKeptAsEdited'] = 1;
    if (prices.unpriced > 0) {
      warnings.push({ code: 'FIELD_ROWS_UNPRICED', message: `${prices.unpriced} of the field have no price: the prices were edited by hand, so the sync leaves them for an admin to price.` });
    }
  }
  return { stats, warnings };
}
