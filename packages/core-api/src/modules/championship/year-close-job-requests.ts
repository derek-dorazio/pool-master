/**
 * The year-end job (#2021, #2666): CLOSE_LEAGUE_CHAMPIONSHIP_YEAR closes one league's championship
 * year. Only the year check job (`year-check-service.ts`) queues it, once the year is past its
 * settle date and every contest it counts is final, and the hourly check (`year-settle-service.ts`)
 * for a closed year with no standings stored; no event does. The dedupe key holds one job
 * waiting per league and year.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

/** A league and the year to close. */
export const CloseLeagueChampionshipYearJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
  championshipYear: z.number().int(),
});
export type CloseLeagueChampionshipYearJobPayload = z.infer<typeof CloseLeagueChampionshipYearJobPayloadSchema>;

/** The year-end job for one league's year. */
export function closeLeagueChampionshipYearJob(jobs: Pick<BackgroundJobQueue, 'request'>, payload: CloseLeagueChampionshipYearJobPayload): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR, payload, {
    dedupeKey: `${BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR}:${payload.leagueId}:${String(payload.championshipYear)}`,
  });
}
