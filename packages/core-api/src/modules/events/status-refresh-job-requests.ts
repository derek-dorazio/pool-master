/**
 * The payload of the jobs that caught an event's statuses up with its Matches (#2013, #1953). No
 * write queues them any more: a switch-on and a release derive the event in their own unit of work
 * (`EventDerivations`, #3111), as every result writer does. A job queued before that still runs;
 * #3119 drops the job types.
 */

import { z } from 'zod';

export const RefreshStatusJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
