/**
 * The payload of the job that dated each Season slot of one event from its placed Games (#2689).
 * No write queues it any more: each writer derives its event's slot dates in its own unit of work
 * (`EventDerivations`, #3111). A job queued before that still runs
 * `SeasonSlotDatesService.refreshFromGames`; #3119 drops the job type.
 */

import { z } from 'zod';

export const RefreshSeasonSlotDatesJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
