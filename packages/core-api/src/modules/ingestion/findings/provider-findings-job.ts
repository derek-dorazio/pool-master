/**
 * The CHECK_PROVIDER_FINDINGS job (#2921): its payload and the request the sync tick queues, one
 * per provider with a synced league each tick. Its runner is `ProviderFindingsCheck.run`, which
 * reads the provider's leagues and their Games, slots and live events again when it runs.
 */

import { z } from 'zod';
import { BackgroundJobType, ProviderCode, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobOptions, BackgroundJobQueue } from '../../background-jobs/background-job-queue';

export const CheckProviderFindingsJobPayloadSchema = z.object({
  /** The provider, by its code: a job holds only our own ids, never a feed's. */
  providerCode: z.enum(ProviderCode),
  /** The provider's synced leagues at the tick that queued the job. */
  sportLeagueIds: z.array(z.uuid()).min(1),
});
export type CheckProviderFindingsJobPayload = z.infer<typeof CheckProviderFindingsJobPayloadSchema>;

/**
 * The job checking one provider's findings. Its dedupe key holds one such job waiting per
 * provider, so a tick that comes round before the job has run queues nothing more.
 */
export function checkProviderFindingsJob(
  jobs: Pick<BackgroundJobQueue, 'request'>,
  payload: CheckProviderFindingsJobPayload,
  options: Omit<BackgroundJobOptions, 'dedupeKey'>,
): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CHECK_PROVIDER_FINDINGS, payload, {
    ...options,
    dedupeKey: `${BackgroundJobType.CHECK_PROVIDER_FINDINGS}:${payload.providerCode}`,
  });
}
