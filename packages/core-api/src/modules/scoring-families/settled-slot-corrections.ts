/**
 * SettledSlotCorrections — the one step every result writer takes before it stores a result that
 * changes a Season slot's play (18.B): a slot that is COMPLETED has settled its contests on the
 * results as they stood, so a change now leaves those standings behind. The new result is still
 * stored (the feed is the source of truth, ADR 0013); a root admin is told through a
 * RESULT_CHANGED_AFTER_SETTLEMENT finding on the slot, and re-settles it. A slot still being
 * played settles with the change on its own, so nothing is raised for it.
 *
 * Writers call it before their write, outside its transaction (findings are written by their own
 * service): a raise that fails stops the write, so the sync's retry writes and raises again, and a
 * write that fails after the raise leaves a finding whose Re-settle changes nothing.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { SlotStatusRepository } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';

export interface SettledSlotCorrectionsDeps {
  /** The event's Season slots and their status: one read per call. */
  slots: Pick<SlotStatusRepository, 'findBySportEvent'>;
  /** Where a change in a COMPLETED slot is raised for a root admin. */
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  logger?: FastifyBaseLogger;
}

export class SettledSlotCorrections {
  constructor(private readonly deps: SettledSlotCorrectionsDeps) {}

  /**
   * Raises RESULT_CHANGED_AFTER_SETTLEMENT for each of `seasonSlotIds` that is COMPLETED, given
   * results of the event about to change in those slots. Reads nothing when no slot is named.
   */
  async raiseIfSettled(sportEventId: string, seasonSlotIds: Iterable<string>): Promise<void> {
    const changed = new Set(seasonSlotIds);
    if (changed.size === 0) return;
    const settled = (await this.deps.slots.findBySportEvent(sportEventId))
      .filter((slot) => changed.has(slot.seasonSlotId) && slot.status === SeasonSlotStatus.COMPLETED);
    if (settled.length === 0) return;
    this.deps.logger?.warn(
      { action: 'results.changedAfterSettlement', sportEventId, seasonSlotIds: settled.map((slot) => slot.seasonSlotId) },
      'A result changed after its slot completed; raised a finding for a root admin',
    );
    await this.deps.findings.raise(settled.map((slot) => ({
      kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: slot.sportLeagueId,
      sportEventId,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: slot.seasonSlotId,
    })));
  }
}
