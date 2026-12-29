/**
 * The CONTEST_ENTRY_REMINDERS (#2848) and SEND_CONTEST_ENTRY_REMINDER (#4109) jobs' handlers, apart from their payloads so the job registry's
 * schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { ContestEntryRemindersJobPayload, SendContestEntryReminderJobPayload } from './entry-reminder-job';
import type { EntryReminders } from './entry-reminders';

/**
 * The job's handler, checking the contest at the time the job runs. A check that throws fails its
 * job for good, with no runner retry: the sweep is the retry, queueing a fresh job every five
 * minutes while the contest's check is still due, so a contest that keeps failing leaves one FAILED
 * row each sweep rather than a growing chain of retries.
 */
export function contestEntryRemindersJobHandler(reminders: Pick<EntryReminders, 'remindContest'>, now: () => Date) {
  return async ({ contestId }: ContestEntryRemindersJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await reminders.remindContest(contestId, now());
    } catch (error) {
      throw new PermanentBackgroundJobError('The entry reminder check failed', { cause: error });
    }
  };
}

/** A manual send's handler: a failed email fails the job and the runner tries it again; the outbox keeps a person from being told twice. */
export function sendContestEntryReminderJobHandler(reminders: Pick<EntryReminders, 'remindBySend'>, now: () => Date) {
  return ({ contestEntryReminderSendId }: SendContestEntryReminderJobPayload): Promise<BackgroundJobAnswer> => reminders.remindBySend(contestEntryReminderSendId, now());
}
