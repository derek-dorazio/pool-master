/**
 * The payload of the job that worked out one event's lock times (#3077). No write queues it any
 * more: each writer derives its event's locks in its own unit of work (`EventDerivations`, #3111).
 * A job queued before that still runs `LockTimeService.refreshEventLocks`; #3119 drops the job type.
 */

import { z } from 'zod';

export const RefreshEventLocksJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
