/**
 * The jobs of a root admin's Re-settle of a Season slot (18.B, ADR 0013): the Re-settle's record
 * is written with RESETTLE_SLOT_CONTESTS, which queues one RESETTLE_CONTEST per contest it
 * settles again, as 18.A's slot job fans out. A slot can be covered by hundreds of contests across
 * leagues, so the request writes one job and each contest is settled again in a job of its own.
 * Their handlers are `SlotResettleService.resettleSlotContests` and `.resettleContest`.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const ResettleSlotContestsJobPayloadSchema = z.object({
  /** The Re-settle recorded (`SeasonSlotResettle`). */
  seasonSlotResettleId: z.string().min(1),
  /** The Season slot re-settled: its findings resolve once every contest is settled again. */
  seasonSlotId: z.string().min(1),
  /** The event the slot is played in, which the job's record is scoped to. */
  sportEventId: z.string().min(1),
});
export type ResettleSlotContestsJobPayload = z.infer<typeof ResettleSlotContestsJobPayloadSchema>;

export const ResettleContestJobPayloadSchema = z.object({
  /** One contest of a Re-settle (`SeasonSlotResettleContest`). */
  seasonSlotResettleContestId: z.string().min(1),
});
export type ResettleContestJobPayload = z.infer<typeof ResettleContestJobPayloadSchema>;

/** The job for one contest of a Re-settle; its dedupe key holds one waiting per contest row. */
export function resettleContestJob(jobs: Pick<BackgroundJobQueue, 'request'>, seasonSlotResettleContestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.RESETTLE_CONTEST, { seasonSlotResettleContestId }, {
    dedupeKey: `${BackgroundJobType.RESETTLE_CONTEST}:${seasonSlotResettleContestId}`,
  });
}

/** A Re-settle recorded queues its fan-out, written with the record (one per Re-settle). */
export const resettleSlotContestsHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_RESETTLE_REQUESTED> = {
  key: 'resettle-slot-contests',
  queues: [BackgroundJobType.RESETTLE_SLOT_CONTESTS],
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.RESETTLE_SLOT_CONTESTS,
    { seasonSlotResettleId: event.seasonSlotResettleId, seasonSlotId: event.seasonSlotId, sportEventId: event.sportEventId },
    { dedupeKey: `${BackgroundJobType.RESETTLE_SLOT_CONTESTS}:${event.seasonSlotResettleId}` },
  )],
};
