/**
 * The jobs of a root admin's Re-settle of a Season slot (18.B, domain-model-concepts §4 *Not in the model*). The request queues
 * RESETTLE_SLOT_CONTESTS, which queues one RESETTLE_CONTEST per contest covering the slot, as
 * 18.A's slot job fans out, and one CLOSE_RESETTLED_SLOT_FINDINGS that closes the slot's findings
 * once every contest has been settled again. A slot can be covered by hundreds of contests across
 * leagues, so each contest is settled again in a job of its own. A Re-settle keeps no record of its
 * own: these jobs' rows are its record (who asked, when, and what each did), and
 * `Contest.resettledAt` when each contest was last settled again. Their handlers are on
 * `SlotResettleService`.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const ResettleSlotContestsJobPayloadSchema = z.object({
  /** The Season slot re-settled. */
  seasonSlotId: z.string().min(1),
  /** The event the slot is played in, which the job's record is scoped to. */
  sportEventId: z.string().min(1),
  /**
   * When the root admin asked: a contest re-settled at or after it is done, and only findings last
   * seen before it close.
   */
  requestedAt: z.iso.datetime(),
});
export type ResettleSlotContestsJobPayload = z.infer<typeof ResettleSlotContestsJobPayloadSchema>;

export const ResettleContestJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  /** The Season slot re-settled, settled again on the contest. */
  seasonSlotId: z.string().min(1),
  /** When the Re-settle was asked for: a contest already re-settled at or after it is skipped. */
  requestedAt: z.iso.datetime(),
});
export type ResettleContestJobPayload = z.infer<typeof ResettleContestJobPayloadSchema>;

export const CloseResettledSlotFindingsJobPayloadSchema = z.object({
  seasonSlotId: z.string().min(1),
  /** The event the slot is played in, which the job's record is scoped to. */
  sportEventId: z.string().min(1),
  /** When the Re-settle was asked for: the contests must be re-settled at or after it, and the findings last seen before it close. */
  requestedAt: z.iso.datetime(),
  /** When it stops waiting on contests not settled again (a contest job that failed for good), leaving the findings open. */
  giveUpAt: z.iso.datetime(),
});
export type CloseResettledSlotFindingsJobPayload = z.infer<typeof CloseResettledSlotFindingsJobPayloadSchema>;

/** How long the close job waits between looks at the contests: they settle in minutes. */
export const RESETTLE_CHECK_EVERY_MS = 10 * 60 * 1000;
/** How long the close job waits in all before it gives up and leaves the findings open. */
const RESETTLE_GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * The Re-settle's first job, which the root admin's request queues. Keyed by the slot, so a double
 * submit (or a retried request) while one waits queues nothing more (#3015): two would re-settle
 * the slot twice and queue two contest jobs for each contest, each keyed by its own request.
 */
export function resettleSlotContestsJob(jobs: Pick<BackgroundJobQueue, 'request'>, payload: { seasonSlotId: string; sportEventId: string; requestedAt: Date }): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.RESETTLE_SLOT_CONTESTS, { ...payload, requestedAt: payload.requestedAt.toISOString() }, {
    dedupeKey: `${BackgroundJobType.RESETTLE_SLOT_CONTESTS}:${payload.seasonSlotId}`,
  });
}

/**
 * The job that settles one contest again. Keyed by the contest and the request, so a retry of the
 * slot's job queues no second one while the first waits: twins could run at once and both email.
 */
export function resettleContestJob(jobs: Pick<BackgroundJobQueue, 'request'>, payload: { contestId: string; seasonSlotId: string; requestedAt: string }): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.RESETTLE_CONTEST, payload, {
    dedupeKey: `${BackgroundJobType.RESETTLE_CONTEST}:${payload.contestId}:${payload.requestedAt}`,
  });
}

/**
 * The job that closes the slot's findings once its contests are settled again: its first look a
 * check interval out. Keyed by the slot and the request, so a retry of the slot's job queues no
 * second one while the first waits.
 */
export function closeResettledSlotFindingsJob(
  jobs: Pick<BackgroundJobQueue, 'request'>,
  payload: { seasonSlotId: string; sportEventId: string; requestedAt: string },
  now: Date,
): BackgroundJobRequest {
  const requested = new Date(payload.requestedAt);
  return jobs.request(
    BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS,
    { ...payload, giveUpAt: new Date(requested.getTime() + RESETTLE_GIVE_UP_AFTER_MS).toISOString() },
    {
      runAt: new Date(now.getTime() + RESETTLE_CHECK_EVERY_MS),
      dedupeKey: `${BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS}:${payload.seasonSlotId}:${payload.requestedAt}`,
    },
  );
}
