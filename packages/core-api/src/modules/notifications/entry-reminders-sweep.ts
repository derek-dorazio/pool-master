/**
 * The entry reminder sweep (#1170, #2848, #3415): every five minutes it queues one
 * CONTEST_ENTRY_REMINDERS job per contest whose next reminder check has come, in one insert, and
 * works out no contest's reminders itself, so its cost does not grow with the contests due and one
 * slow or failing contest holds up no other. Each job (`EntryReminders.remindContest`) checks one
 * contest. A contest whose job is still waiting queues nothing more. Its root hands it its due read
 * and the job starter only (architecture-rules §4).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository } from '@poolmaster/shared/db';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import type { DueNotifications } from './due-notifications-scheduler';
import { contestEntryRemindersJob } from './entry-reminder-job';

export interface EntryRemindersSweepDeps {
  contests: Pick<ContestRepository, 'findReminderCheckIdsDue'>;
  /** With no reminder hours set, no contest is checked. */
  readConfig: () => Pick<EmailConfig, 'entryReminderHours'>;
  /** The sweep's timer starts each contest's check (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  logger?: FastifyBaseLogger;
}

export class EntryRemindersSweep implements DueNotifications {
  constructor(private readonly deps: EntryRemindersSweepDeps) {}

  /**
   * Queues a reminder check for each contest whose next check has come by `now`; none when no
   * reminder hours are set.
   */
  async queueDue(now: Date): Promise<void> {
    if (this.deps.readConfig().entryReminderHours.length === 0) return;
    // Only the contests whose check has come are read (#1170), not every open and live contest.
    const contestIds = await this.deps.contests.findReminderCheckIdsDue(now);
    if (contestIds.length === 0) return;
    const queuedCount = await this.deps.jobs.enqueueAll(contestIds.map((contestId) => contestEntryRemindersJob(this.deps.jobs, contestId)));
    this.deps.logger?.debug({ action: 'email.entryReminders.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Entry reminder sweep queued its contests\' checks');
  }
}
