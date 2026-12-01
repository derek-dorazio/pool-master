/**
 * The SYNC_EVENT_BOX_SCORES job's payload (#2026 part B): one event's due box scores, naming the
 * Games to read. The sync tick queues one per event on the BOX_SCORES interval. What started it is
 * the job's own (#1861), not the payload's.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobOptions, BackgroundJobQueue } from '../../background-jobs/background-job-queue';

export const SyncEventBoxScoresJobPayloadSchema = z.object({
  sportLeagueId: z.uuid(),
  sportEventId: z.uuid(),
  sportEventRoundMatchGameIds: z.array(z.uuid()).min(1),
});
export type SyncEventBoxScoresJobPayload = z.infer<typeof SyncEventBoxScoresJobPayloadSchema>;

/** The job reading one event's due box scores. Its dedupe key holds one such job waiting per event. */
export function syncEventBoxScoresJob(
  jobs: Pick<BackgroundJobQueue, 'request'>,
  payload: SyncEventBoxScoresJobPayload,
  options: Omit<BackgroundJobOptions, 'dedupeKey'>,
): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SYNC_EVENT_BOX_SCORES, { ...payload, sportEventRoundMatchGameIds: [...payload.sportEventRoundMatchGameIds].sort() }, {
    ...options,
    dedupeKey: `${BackgroundJobType.SYNC_EVENT_BOX_SCORES}:${payload.sportEventId}`,
  });
}
