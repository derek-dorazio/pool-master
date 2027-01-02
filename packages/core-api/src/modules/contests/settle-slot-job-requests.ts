/**
 * The job that settles contests when a covered slot finishes (18.A, #2017, #4552): a Season slot
 * that completes or is cancelled queues SETTLE_SLOT_CONTESTS in the write that moved it. A slot
 * can be covered by hundreds of contests across leagues, so each is an item of that one job and
 * settles in a unit of work of its own. Its list and its item's work are
 * `EventLifecycleService.listSlotContestsToSettle` and `settleSlotContest`.
 */

import { z } from 'zod';
import { BackgroundJobType, isSlotStatusSettled, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

const SettleSlotContestsFields = {
  /** The Season slot that finished (`SportLeagueSeasonCompetitionSlot`). */
  seasonSlotId: z.string().min(1),
  /** When its contests settle: the moment the slot finished. */
  settleAt: z.iso.datetime(),
};

/**
 * A slot an event plays names the event, which the job's record is scoped to; a slot no event
 * plays, finished by a root admin (#2644), names none. The one naming its event is tried first.
 */
export const SettleSlotContestsJobPayloadSchema = z.union([
  z.object({ ...SettleSlotContestsFields, sportEventId: z.string().min(1) }),
  z.object(SettleSlotContestsFields),
]);
export type SettleSlotContestsJobPayload = z.infer<typeof SettleSlotContestsJobPayloadSchema>;

/**
 * The job for one slot that just finished. A finished slot never moves again, so one such job per
 * slot is all there is; its dedupe key keeps it one however often it is asked for.
 */
function settleSlotContestsJob(jobs: JobRequests, { sportEventId, ...payload }: { seasonSlotId: string; sportEventId: string | null; settleAt: Date }): BackgroundJobRequest {
  const settleAt = payload.settleAt.toISOString();
  return jobs.request(BackgroundJobType.SETTLE_SLOT_CONTESTS, sportEventId === null ? { ...payload, settleAt } : { ...payload, sportEventId, settleAt }, {
    dedupeKey: `${BackgroundJobType.SETTLE_SLOT_CONTESTS}:${payload.seasonSlotId}`,
  });
}

/**
 * A covered slot that completes or is cancelled settles its contests (18.A): every type but
 * squares, which settle on their one Game (`settleDecidedGameContestsHandler`). An event finishing
 * settles nothing of its own: it finishes because its slots did.
 */
export const settleFinishedSlotContestsHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED> = {
  key: 'settle-finished-slot-contests',
  queues: [BackgroundJobType.SETTLE_SLOT_CONTESTS],
  when: (event) => isSlotStatusSettled(event.to),
  jobs: (event, { queue }) => [settleSlotContestsJob(queue, {
    seasonSlotId: event.seasonSlotId,
    sportEventId: event.sportEventId,
    settleAt: event.changedAt,
  })],
};
