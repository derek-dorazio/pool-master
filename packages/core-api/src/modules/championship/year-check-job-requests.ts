/**
 * The championship year check job (#2922): CHECK_CHAMPIONSHIP_YEAR checks one OPEN year past its
 * settle date. Only the hourly year check (`year-settle-service.ts`) queues it, one job per due
 * year; the job (`ChampionshipYearCheck.checkJobYear`) waits on the year's unfinished contests,
 * queues its leagues' year ends, or settles it.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

/** The year to check. */
export const CheckChampionshipYearJobPayloadSchema = z.object({
  championshipYear: z.number().int(),
});
export type CheckChampionshipYearJobPayload = z.infer<typeof CheckChampionshipYearJobPayloadSchema>;

/**
 * The check of one due year. Its dedupe key holds one such job per year still waiting for its
 * first try, so an hourly run that finds the year again before it runs queues nothing more.
 */
export function checkChampionshipYearJob(jobs: Pick<BackgroundJobQueue, 'request'>, championshipYear: number): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR, { championshipYear }, {
    dedupeKey: `${BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR}:${String(championshipYear)}`,
  });
}
