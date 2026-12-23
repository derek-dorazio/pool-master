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
import type { BackgroundJobRepository } from '@poolmaster/shared/db';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/**
 * Who started a Re-settle (#3060): a root admin's press, or a correction to the settled slot. A
 * correction's Re-settle waits for a slot whose games stopped completing it, and its end is told
 * to the root admins; a root admin's own press is not.
 */
export const ResettleOf = {
  ROOT_ADMIN: 'ROOT_ADMIN',
  CORRECTION: 'CORRECTION',
} as const;
export type ResettleOf = (typeof ResettleOf)[keyof typeof ResettleOf];

export const ResettleSlotContestsJobPayloadSchema = z.object({
  of: z.enum(ResettleOf),
  /** The Season slot re-settled. */
  seasonSlotId: z.string().min(1),
  /** The event the slot is played in, which the job's record is scoped to. */
  sportEventId: z.string().min(1),
  /**
   * When the root admin asked, or when a correction's Re-settle is due (#3060), and each next look
   * while it waits for the slot to complete again: a contest re-settled at or after it is done,
   * and only findings last seen before it close.
   */
  requestedAt: z.iso.datetime(),
  /**
   * When the Re-settle was first asked for or due (#3060), kept while it waits: its one-day give-up
   * counts from it, and the root admins are told once about it.
   */
  askedAt: z.iso.datetime(),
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
  of: z.enum(ResettleOf),
  seasonSlotId: z.string().min(1),
  /** The event the slot is played in, which the job's record is scoped to. */
  sportEventId: z.string().min(1),
  /** When the Re-settle was asked for: the contests must be re-settled at or after it, and the findings last seen before it close. */
  requestedAt: z.iso.datetime(),
  /** When the Re-settle was first asked for or due, which the root admins are told about once (#3060). */
  askedAt: z.iso.datetime(),
  /** When it stops waiting on contests not settled again (a contest job that failed for good), leaving the findings open. */
  giveUpAt: z.iso.datetime(),
});
export type CloseResettledSlotFindingsJobPayload = z.infer<typeof CloseResettledSlotFindingsJobPayloadSchema>;

/** How long the close job waits between looks at the contests: they settle in minutes. */
export const RESETTLE_CHECK_EVERY_MS = 10 * 60 * 1000;
/**
 * How long the close job waits in all before it gives up and leaves the findings open; and how
 * long a correction's Re-settle waits for a slot whose games stopped completing it (#3060).
 */
export const RESETTLE_GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * The key a slot's Re-settle job waits under: one per slot, which every later request joins, and
 * by which the one waiting is found (#3346).
 */
function resettleSlotContestsKey(seasonSlotId: string): string {
  return `${BackgroundJobType.RESETTLE_SLOT_CONTESTS}:${seasonSlotId}`;
}

/**
 * When each slot's Re-settle waiting to run is due, by Season slot id (#3346, #3088): the one job
 * under the slot's key, a correction's or a root admin's. A slot with none waiting is absent. One
 * read however many slots: what the Re-settle's own answers and the Findings page both read.
 */
export async function queuedResettlesOf(queued: Pick<BackgroundJobRepository, 'queuedRunAtOf'>, seasonSlotIds: readonly string[]): Promise<Map<string, Date>> {
  const slotIds = [...new Set(seasonSlotIds)];
  if (slotIds.length === 0) return new Map();
  const dueAts = await queued.queuedRunAtOf(slotIds.map(resettleSlotContestsKey));
  return new Map(slotIds.flatMap((seasonSlotId) => {
    const dueAt = dueAts.get(resettleSlotContestsKey(seasonSlotId));
    return dueAt === undefined ? [] : [[seasonSlotId, dueAt] as const];
  }));
}

/**
 * The Re-settle's first job, which the root admin's request queues at once and a correction to
 * the slot queues a quiet window out, with `requestedAt` its run time (#3060). Keyed by the slot, so a double
 * submit (or a retried request) while one waits queues nothing more (#3015): two would re-settle
 * the slot twice and queue two contest jobs for each contest, each keyed by its own request.
 */
export function resettleSlotContestsJob(
  jobs: JobRequests,
  payload: { of: ResettleOf; seasonSlotId: string; sportEventId: string; requestedAt: Date; askedAt?: Date },
  runAt?: Date,
): BackgroundJobRequest {
  const { askedAt = payload.requestedAt, ...rest } = payload;
  return jobs.request(BackgroundJobType.RESETTLE_SLOT_CONTESTS, { ...rest, requestedAt: payload.requestedAt.toISOString(), askedAt: askedAt.toISOString() }, {
    dedupeKey: resettleSlotContestsKey(payload.seasonSlotId),
    ...(runAt === undefined ? {} : { runAt }),
  });
}

/**
 * How long a correction to a settled slot waits before the slot re-settles by itself (#3060):
 * feeds correct in bursts, and every correction inside the window joins the one waiting job.
 */
const CORRECTION_QUIET_WINDOW_MS = 30 * 60 * 1000;

/**
 * A correction to a settled slot re-settles it by itself (#3060): the slot's Re-settle job, due a
 * quiet window after the change and taking the results stored then. Its key is the slot's, so
 * every later correction while it waits (and a root admin's press) joins it.
 */
export const resettleCorrectedSlotHandler: DomainEventHandler<typeof DomainEventType.SETTLED_SLOT_CORRECTED> = {
  key: 'resettle-corrected-slot',
  queues: [BackgroundJobType.RESETTLE_SLOT_CONTESTS],
  jobs: (event, { queue }) => {
    const runAt = new Date(event.correctedAt.getTime() + CORRECTION_QUIET_WINDOW_MS);
    return [resettleSlotContestsJob(queue, { of: ResettleOf.CORRECTION, seasonSlotId: event.seasonSlotId, sportEventId: event.sportEventId, requestedAt: runAt }, runAt)];
  },
};

/**
 * The job that settles one contest again. Keyed by the contest and the request, so a retry of the
 * slot's job queues no second one while the first waits: twins could run at once and both email.
 */
export function resettleContestJob(jobs: JobRequests, payload: { contestId: string; seasonSlotId: string; requestedAt: string }): BackgroundJobRequest {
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
  jobs: JobRequests,
  payload: { of: ResettleOf; seasonSlotId: string; sportEventId: string; requestedAt: string; askedAt: string },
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
