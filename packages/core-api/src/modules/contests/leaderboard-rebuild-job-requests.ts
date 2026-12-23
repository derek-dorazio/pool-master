/**
 * The retired REBUILD_LEADERBOARDS job (#1463): its payload, and a handler that does nothing.
 * Boards are computed on read and kept per task under their inputs' key since #3114, so no write
 * queues this job any more. The handler stays only so the jobs queued before that deploy finish
 * cleanly; slice 3 of epic #3089 drops the job type and the snapshot table.
 */

import { z } from 'zod';
import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

/**
 * Nothing: no code queues the job, and one queued before #3114 is finished whatever it named, so
 * its old fields (`subject`, `id`) are dropped as the payload is read.
 */
export const RebuildLeaderboardsJobPayloadSchema = z.object({});
export type RebuildLeaderboardsJobPayload = z.infer<typeof RebuildLeaderboardsJobPayloadSchema>;

/**
 * The REBUILD_LEADERBOARDS handler (#3114): a job queued before boards moved to the cache changes
 * nothing, since the next read of each board computes it from its inputs.
 */
export function rebuildLeaderboardsJobHandler() {
  return (_payload: RebuildLeaderboardsJobPayload): Promise<BackgroundJobAnswer> => Promise.resolve({ changedCount: 0 });
}
