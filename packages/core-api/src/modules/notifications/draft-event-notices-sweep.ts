/**
 * The draft event notices sweep (#845 G1, #2917, #3415): every five minutes it finds the drafts
 * whose next slot starts within the warning window and that were not told today, and queues one
 * SPORT_EVENT_STILL_DRAFT_EMAILS job per draft and day, in one insert. It tells no one itself:
 * each job (`DraftEventNotices.noticeEvent`) reads its event again and tells the root admins. A
 * draft whose job for the day is still waiting queues nothing more, and every due draft's told
 * check is one read for the sweep. Its root hands it its due reads and the job starter only
 * (architecture-rules §4).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { EmailService } from '../email';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import type { DueNotifications } from './due-notifications-scheduler';
import { draftsDue, warningAbout, type DraftsDueDeps } from './draft-event-notices';
import { sportEventStillDraftEmailsJob } from './draft-event-notices-job';

export interface DraftEventNoticesSweepDeps extends DraftsDueDeps {
  email: Pick<EmailService, 'toldAbout'>;
  /** The sweep's timer starts each draft's warning (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  logger?: FastifyBaseLogger;
}

export class DraftEventNoticesSweep implements DueNotifications {
  constructor(private readonly deps: DraftEventNoticesSweepDeps) {}

  /**
   * Queues today's warning to the root admins for each draft event close to its start that they
   * were not warned about today.
   */
  async queueDue(now: Date): Promise<void> {
    const due = await draftsDue(this.deps, now, {});
    if (due.length === 0) return;
    const told = await this.deps.email.toldAbout('EVENT_STILL_DRAFT', due.map((draft) => warningAbout(draft, now)));
    const drafts = due.filter((_draft, index) => !told[index]);
    if (drafts.length === 0) return;
    const day = now.toISOString().slice(0, 10);
    const queuedCount = await this.deps.jobs.enqueueAll(drafts.map(({ sportEvent }) => sportEventStillDraftEmailsJob(this.deps.jobs, sportEvent.id, day)));
    this.deps.logger?.debug({ action: 'email.eventStillDraft.swept', data: { dueCount: drafts.length, queuedCount } }, 'Draft event notices sweep queued its drafts');
  }
}
