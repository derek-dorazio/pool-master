/**
 * The job that sends one Sweepstakes draw's receipts (#867, #2853): its payload and the domain event
 * handler that queues it with the draw, in the draw's transaction, so a draw that commits always has
 * its receipts queued. Its handler is `sweepstakesDrawReceiptsJobHandler`.
 *
 * Each receipt is sent once: its outbox idempotency key is the entry, the event and the draw's time
 * (#1362), so a job run again sends nothing new.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const SweepstakesDrawReceiptsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  /** The event the draw dealt: its field, or the first event of a contest covering a whole Season. */
  sportEventId: z.string().min(1),
});
export type SweepstakesDrawReceiptsJobPayload = z.infer<typeof SweepstakesDrawReceiptsJobPayloadSchema>;

/** A contest is drawn once, so its id is the dedupe key. */
export const sendSweepstakesDrawReceiptsHandler: DomainEventHandler<typeof DomainEventType.SWEEPSTAKES_DRAWN> = {
  key: 'send-sweepstakes-draw-receipts',
  queues: [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS],
  jobs: ({ contestId, sportEventId }, { queue }) => [
    queue.request(BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS, { contestId, sportEventId }, {
      dedupeKey: `${BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS}:${contestId}`,
    }),
  ],
};
