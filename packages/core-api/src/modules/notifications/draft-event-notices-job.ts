/**
 * The job that warns the root admins of one draft event (#2917): its payload and the request the
 * draft event notices sweep queues. Its handler is `sportEventStillDraftEmailsJobHandler`, which
 * runs `DraftEventNotices.noticeEvent`: it reads the event again when the job runs, so an event
 * released meanwhile is told nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const SportEventStillDraftEmailsJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
export type SportEventStillDraftEmailsJobPayload = z.infer<typeof SportEventStillDraftEmailsJobPayloadSchema>;

/**
 * The job for one draft due its warning on `day` (the sweep's UTC date). Its dedupe key holds one
 * waiting per event and day, so a sweep that finds the draft again before the job runs queues
 * nothing more.
 */
export function sportEventStillDraftEmailsJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string, day: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS}:${sportEventId}:${day}`,
  });
}
