/**
 * The retired REBUILD_LEADERBOARDS job (#1463): its payload, and a handler that does nothing.
 * Boards are computed on read and kept per task under their inputs' key since #3114, so no write
 * queues this job any more. The handler stays only so the jobs queued before that deploy finish
 * cleanly; slice 3 of epic #3089 drops the job type and the snapshot table.
 */

import { z } from 'zod';
import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

/** What a rebuild job covered. */
export const LeaderboardRebuildSubject = {
  /** Every stored board of the contests on one event. */
  EVENT: 'EVENT',
  /** The stored boards of one contest. */
  CONTEST: 'CONTEST',
} as const;
export type LeaderboardRebuildSubject = (typeof LeaderboardRebuildSubject)[keyof typeof LeaderboardRebuildSubject];

export const RebuildLeaderboardsJobPayloadSchema = z.object({
  subject: z.enum([LeaderboardRebuildSubject.EVENT, LeaderboardRebuildSubject.CONTEST]),
  id: z.string().min(1),
});
export type RebuildLeaderboardsJobPayload = z.infer<typeof RebuildLeaderboardsJobPayloadSchema>;

/**
 * The REBUILD_LEADERBOARDS handler (#3114): a job queued before boards moved to the cache changes
 * nothing, since the next read of each board computes it from its inputs.
 */
export function rebuildLeaderboardsJobHandler() {
  return (_payload: RebuildLeaderboardsJobPayload): Promise<BackgroundJobAnswer> => Promise.resolve({ changedCount: 0 });
}
