/**
 * The payload of the job that ran the tiebreaker game rule for each slot of one event (#2048). No
 * write queues it any more: each writer derives its event's tiebreaker games in its own unit of work
 * (`EventDerivations`, #3111). A job queued before that still runs `SlotTiebreakerService.refresh`;
 * #3119 drops the job type.
 */

import { z } from 'zod';

export const RefreshSlotTiebreakersJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
