/**
 * The job that tells members the start a synced event settled on after a move they were not told
 * of (#1735, #3150): its payload, and its request. The league events sync answers one per event
 * whose held-back start settled, with its run's outcome (#3152). Its runner is
 * `SportEventService.tellSettledStart`, which reads the event and the start members were last told
 * as they stand when the job runs, so each event is told in a job of its own however many settle in
 * one run. The dedupe key holds one such job waiting per event, so runs close together queue one.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';

export const TellSettledEventStartJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/** An event whose held-back start the feed left where it was is told it in its own job. */
export function tellSettledEventStartJob(jobs: JobRequests, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.TELL_SETTLED_EVENT_START, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.TELL_SETTLED_EVENT_START}:${sportEventId}`,
  });
}
