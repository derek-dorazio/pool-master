/**
 * The jobs that settle contests when a covered slot finishes (18.A, #2017): a Season slot that
 * completes or is cancelled queues SETTLE_SLOT_CONTESTS in the write that moved it, and that job
 * queues one SETTLE_CONTEST per contest covering the slot. A slot can be covered by hundreds of
 * contests across leagues, so the slot's job only fans out; each contest settles in a job keyed by
 * the contest (plan §7). Their handlers are `EventLifecycleService.settleSlotContests` and
 * `ContestSettlementService.settleContest`.
 */

import { z } from 'zod';
import { BackgroundJobType, isSlotStatusSettled, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { QueuesJobs, RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { ContestSettlementService } from './contest-settlement-service';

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

export const SettleContestJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  /** When the contest's finished slots settle: the moment the slot that queued it finished. */
  settleAt: z.iso.datetime(),
});
export type SettleContestJobPayload = z.infer<typeof SettleContestJobPayloadSchema>;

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
 * The job for one contest a finished slot covers. Its dedupe key holds one waiting per contest, so
 * two of its slots finishing before it runs settle it once: the job reads the contest's slots as
 * they then stand and settles every finished one not settled yet.
 */
export function settleContestJob(jobs: JobRequests, contestId: string, settleAt: Date): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SETTLE_CONTEST, { contestId, settleAt: settleAt.toISOString() }, {
    dedupeKey: `${BackgroundJobType.SETTLE_CONTEST}:${contestId}`,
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

/**
 * The SETTLE_CONTEST job's handler: settles one contest as its covered slots then stand. It
 * reports the slots it froze, and the contest itself when it completed; a contest still waiting on
 * its Games' final box scores runs again later (#2670).
 */
export function settleContestJobHandler(settlement: Pick<ContestSettlementService, 'settleContest'>) {
  return async (payload: SettleContestJobPayload): Promise<BackgroundJobAnswer> => {
    const settled = await settlement.settleContest(payload.contestId, { settleAt: new Date(payload.settleAt) });
    // A contest picking players waits on its Games' final box scores (#2670): the job looks again,
    // and never gives up, since it must not settle on unseen stats; a root admin is told meanwhile.
    const { waiting } = settled;
    if (waiting !== null) return new QueuesJobs(waiting.readJobs, () => new RunAgainLater(waiting.recheckAt, `contest ${payload.contestId} waits on final box scores`));
    return { changedCount: settled.slotsSettled + (settled.completed ? 1 : 0) };
  };
}
