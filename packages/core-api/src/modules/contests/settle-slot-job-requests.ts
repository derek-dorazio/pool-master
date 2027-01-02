/**
 * The one job that settles a Season slot's contests, whatever the cause (18.A, 18.B, #2017, #4552,
 * #4553): SETTLE_SLOT_CONTESTS, queued in the write that finished the slot, a quiet window after a
 * correction to its settled results, and by a root admin's Re-settle. The payload is the same for
 * each: the slot's results revision, read as the job runs, says which contests are due
 * (`slotsDueOf`). A slot can be covered by hundreds of contests across leagues, so each is an item
 * of the job and settles in a unit of work of its own. Its list and its item's work are
 * `EventLifecycleService.listSlotContestsToSettle` and `settleSlotContest`; its close is
 * `SlotResettleService.closeSlotSettle`.
 */

import { z } from 'zod';
import { BackgroundJobType, CORRECTION_QUIET_WINDOW_MS, isSlotStatusSettled, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobRepository } from '@poolmaster/shared/db';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

const SettleSlotContestsFields = {
  /** The Season slot whose contests settle (`SportLeagueSeasonCompetitionSlot`). */
  seasonSlotId: z.string().min(1),
  /** When its contests settle: the moment the slot finished, or when a later settle of it was due. */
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
 * The key a slot's settle job waits under: one per slot, which every later request joins while it
 * waits (a correction during the quiet window, a root admin's press), and by which the one
 * waiting is found (#3346). A job that has started holds no key, so a correction landing while
 * it runs queues the next one.
 */
function settleSlotContestsKey(seasonSlotId: string): string {
  return `${BackgroundJobType.SETTLE_SLOT_CONTESTS}:${seasonSlotId}`;
}

/**
 * The slot's settle job, due now or at `runAt`. Keyed by the slot, so a double submit or a second
 * cause while one waits queues nothing more (#3015): the one waiting reads the slot's revision
 * when it runs, and so takes in every cause that joined it.
 */
export function settleSlotContestsJob(
  jobs: JobRequests,
  { sportEventId, ...payload }: { seasonSlotId: string; sportEventId: string | null; settleAt: Date },
  runAt?: Date,
): BackgroundJobRequest {
  const settleAt = payload.settleAt.toISOString();
  return jobs.request(BackgroundJobType.SETTLE_SLOT_CONTESTS, sportEventId === null ? { ...payload, settleAt } : { ...payload, sportEventId, settleAt }, {
    dedupeKey: settleSlotContestsKey(payload.seasonSlotId),
    ...(runAt === undefined ? {} : { runAt }),
  });
}

/**
 * When each slot's settle job waiting to run is due, by Season slot id (#3346, #3088): the one job
 * under the slot's key. A slot with none waiting is absent. One read however many slots: what a
 * Re-settle's own answers and the Findings page both read.
 */
export async function queuedSlotSettlesOf(queued: Pick<BackgroundJobRepository, 'queuedRunAtOf'>, seasonSlotIds: readonly string[]): Promise<Map<string, Date>> {
  const slotIds = [...new Set(seasonSlotIds)];
  if (slotIds.length === 0) return new Map();
  const dueAts = await queued.queuedRunAtOf(slotIds.map(settleSlotContestsKey));
  return new Map(slotIds.flatMap((seasonSlotId) => {
    const dueAt = dueAts.get(settleSlotContestsKey(seasonSlotId));
    return dueAt === undefined ? [] : [[seasonSlotId, dueAt] as const];
  }));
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
 * A correction to a settled slot settles it again by itself (#3060, #4553): the slot's settle job,
 * due a quiet window after the change and taking the results stored then. The write that
 * corrected the value raised the slot's results revision, which makes its contests due; this only
 * queues the job that settles them. A slot whose games stop completing it is not written until
 * the write that completes it again raises its revision, and so queues this once more.
 */
export const settleCorrectedSlotContestsHandler: DomainEventHandler<typeof DomainEventType.SETTLED_SLOT_CORRECTED> = {
  key: 'settle-corrected-slot-contests',
  queues: [BackgroundJobType.SETTLE_SLOT_CONTESTS],
  jobs: (event, { queue }) => {
    const runAt = new Date(event.correctedAt.getTime() + CORRECTION_QUIET_WINDOW_MS);
    return [settleSlotContestsJob(queue, { seasonSlotId: event.seasonSlotId, sportEventId: event.sportEventId, settleAt: runAt }, runAt)];
  },
};
