/**
 * The job that moves every league whose Premium preview period has ended to Free (#986, #3415):
 * its payload, the request the preview notices sweep queues while any league's has ended, and its
 * handler. The sweep only finds and queues; the move is this job's write (architecture-rules §4).
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { LeaguePlanService } from './league-plan-service';

export const MoveEndedPlansToFreeJobPayloadSchema = z.object({});
export type MoveEndedPlansToFreeJobPayload = z.infer<typeof MoveEndedPlansToFreeJobPayloadSchema>;

/**
 * The one job that moves the ended plans. Its dedupe key holds one waiting at most, so a sweep
 * that finds the ended leagues again before it runs queues nothing more.
 */
export function moveEndedPlansToFreeJob(jobs: JobRequests): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE, {}, {
    dedupeKey: BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE,
  });
}

/**
 * The job's handler: every league whose renewal date has passed by the time it runs moves to Free,
 * each logged as a plan change made by no one. A run that finds none (another try moved them, or
 * a root admin extended the gift meanwhile) leaves no row.
 */
export function moveEndedPlansToFreeJobHandler(plans: Pick<LeaguePlanService, 'moveEndedToFree'>, now: Clock) {
  return async (): Promise<BackgroundJobAnswer> => {
    const moved = await plans.moveEndedToFree(now());
    return moved === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: moved, result: { moved } };
  };
}
