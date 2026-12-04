import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobOptions, BackgroundJobQueue } from '../../background-jobs/background-job-queue';

/** One sport league's re-map onto a provider league it is mapped to (#2032). */
export const RemapProviderJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  /** The SportLeagueProviderMapping the league will switch to. */
  sportLeagueProviderMappingId: z.string().min(1),
});
export type RemapProviderJobPayload = z.infer<typeof RemapProviderJobPayloadSchema>;

/**
 * The job re-mapping one league onto a provider league. Its dedupe key holds one such job waiting
 * per league and target, so two presses close together run it once.
 */
export function remapProviderJob(
  jobs: Pick<BackgroundJobQueue, 'request'>,
  payload: RemapProviderJobPayload,
  options: Omit<BackgroundJobOptions, 'dedupeKey'>,
): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.REMAP_PROVIDER, payload, {
    ...options,
    dedupeKey: `${BackgroundJobType.REMAP_PROVIDER}:${payload.sportLeagueId}:${payload.sportLeagueProviderMappingId}`,
  });
}
