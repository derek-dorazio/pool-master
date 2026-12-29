/**
 * The job that checks one contest's entry reminders (#2848): its payload and the request the entry
 * reminder sweep queues. Its handler is `EntryReminders.remindContest`, which reads the contest
 * again when the job runs, so a contest another try has already checked, or whose check moved
 * later, queues nothing.
 *
 * Its sibling, SEND_CONTEST_ENTRY_REMINDER (#4109), sends one a commissioner asked for by hand:
 * queued by the press, in its transaction, and handled by `EntryReminders.remindBySend`.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const ContestEntryRemindersJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type ContestEntryRemindersJobPayload = z.infer<typeof ContestEntryRemindersJobPayloadSchema>;

/**
 * The job for one contest whose reminder check has come. Its dedupe key holds one such job per
 * contest still waiting for its first try, so a sweep that finds the contest again before it runs
 * queues nothing more.
 */
export function contestEntryRemindersJob(jobs: JobRequests, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CONTEST_ENTRY_REMINDERS, { contestId }, {
    dedupeKey: `${BackgroundJobType.CONTEST_ENTRY_REMINDERS}:${contestId}`,
  });
}

export const SendContestEntryReminderJobPayloadSchema = z.object({
  contestEntryReminderSendId: z.string().min(1),
});
export type SendContestEntryReminderJobPayload = z.infer<typeof SendContestEntryReminderJobPayloadSchema>;

/** A commissioner's press: one job for its send, whose id is the dedupe key. */
export const sendContestEntryReminderHandler: DomainEventHandler<typeof DomainEventType.CONTEST_ENTRY_REMINDER_SENT> = {
  key: 'send-contest-entry-reminder',
  queues: [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER],
  jobs: ({ contestEntryReminderSendId }, { queue }) => [
    queue.request(BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER, { contestEntryReminderSendId }, {
      dedupeKey: `${BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER}:${contestEntryReminderSendId}`,
    }),
  ],
};
