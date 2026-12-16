/**
 * The VALUE_SYNCED_FIELD job (#1952, #3061): a field sync's tiers and prices, made from the field
 * and games the sync wrote. The sync writes the job with the field, so a task that stops after the
 * write still has it run; its games are written in the sync's own unit of work, never carried here.
 *
 * Its payload holds our ids only: the event, and the Provider row the field was synced from (its id and code), which
 * the job's FIELD_HAS_NO_ORDER finding is raised against. It reads the stored field when it runs.
 * Its handler is `SyncedFieldValuationService.run` (`synced-field-valuation.ts`).
 */

import { z } from 'zod';
import { BackgroundJobType, isSportEventStatusFinished, ProviderCode, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType, SportEventFieldSynced } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const ValueSyncedFieldJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
  /** The Provider row the field's sync read it from (#3406, #3421: its id with its code): what the job's finding is raised against. */
  provider: z.object({ id: z.uuid(), code: z.enum(ProviderCode) }),
});
export type ValueSyncedFieldJobPayload = z.infer<typeof ValueSyncedFieldJobPayloadSchema>;

/**
 * The job for one event whose field a sync just wrote. Its dedupe key holds one such job per event
 * waiting for its first try: a second sync of the event before it runs queues nothing more, and the
 * waiting job values the field as it stands when it runs, the second sync's included.
 */
function valueSyncedFieldJob(jobs: JobRequests, synced: Omit<SportEventFieldSynced, 'type'>): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.VALUE_SYNCED_FIELD, {
    sportEventId: synced.sportEvent.id,
    provider: { id: synced.provider.id, code: synced.provider.code },
  }, {
    dedupeKey: `${BackgroundJobType.VALUE_SYNCED_FIELD}:${synced.sportEvent.id}`,
  });
}

/**
 * A field sync of an event still to be played tiers and prices the field (#1952). A finished or
 * cancelled event takes none: its tiers and prices are locked since its release.
 */
export const valueSyncedFieldHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_FIELD_SYNCED> = {
  key: 'value-synced-field',
  queues: [BackgroundJobType.VALUE_SYNCED_FIELD],
  when: (event) => !isSportEventStatusFinished(event.sportEvent.status),
  jobs: (event, { queue }) => [valueSyncedFieldJob(queue, event)],
};
