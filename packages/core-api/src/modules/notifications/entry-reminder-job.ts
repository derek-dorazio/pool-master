/**
 * The job that checks one contest's entry reminders (#2848): its payload and the request the entry
 * reminder sweep queues. Its handler is `EntryReminders.remindContest`, which reads the contest
 * again when the job runs, so a contest another try has already checked, or whose check moved
 * later, queues nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const ContestEntryRemindersJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type ContestEntryRemindersJobPayload = z.infer<typeof ContestEntryRemindersJobPayloadSchema>;

/**
 * The job for one contest whose reminder check has come. Its dedupe key holds one such job per
 * contest still waiting for its first try, so a sweep that finds the contest again before it runs
 * queues nothing more.
 */
export function contestEntryRemindersJob(jobs: Pick<BackgroundJobQueue, 'request'>, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CONTEST_ENTRY_REMINDERS, { contestId }, {
    dedupeKey: `${BackgroundJobType.CONTEST_ENTRY_REMINDERS}:${contestId}`,
  });
}
