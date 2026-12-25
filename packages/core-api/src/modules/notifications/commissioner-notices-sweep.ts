/**
 * The commissioner notices sweep (#845, #2850, #3415): every five minutes it works out the leagues
 * due C1, C2, the weekly digest or C4 (`CommissionerNoticesDue`), and queues one
 * LEAGUE_COMMISSIONER_NOTICES job per league due any, in one insert. It looks at the first page of
 * active leagues only; a full page queues a COMMISSIONER_NOTICES_PAGE job for the next (#2825), so
 * no unit grows with the number of leagues. It sends none itself: each job
 * (`CommissionerNotices.noticeLeague`) reads and sends its own league's. Which leagues are due is
 * worked out in the same reads however many leagues there are (#1255, #1336). Its root hands it
 * its due reads and the job starter only (architecture-rules §4).
 */

import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import type { DueNotifications } from './due-notifications-scheduler';
import { CommissionerNoticesDue, type CommissionerNoticesDueDeps } from './commissioner-notices-due';
import { noticesPageRequests } from './commissioner-notices-job';

export interface CommissionerNoticesSweepDeps extends CommissionerNoticesDueDeps {
  /** The sweep's timer starts each league's notices (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
}

export class CommissionerNoticesSweep implements DueNotifications {
  private readonly due: CommissionerNoticesDue;

  constructor(private readonly deps: CommissionerNoticesSweepDeps) {
    this.due = new CommissionerNoticesDue(deps);
  }

  /**
   * The first page of active leagues due C1, C2 or the digest, and every league due C4, each
   * queued its job; a full page queues the next page's job (#2825), which goes on from there.
   */
  async queueDue(now: Date): Promise<void> {
    const contestsNotOpen = await this.due.contestsNotOpen(this.due.runFor(now, null));
    const page = await this.due.pageDue(now, null);
    const requests = noticesPageRequests(this.deps.jobs, now, page, contestsNotOpen.map(({ league }) => league.id));
    if (requests.length === 0) return;
    await this.deps.jobs.enqueueAll(requests);
  }
}
