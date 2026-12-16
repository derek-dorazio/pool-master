/**
 * The commissioner notices sweep (#845, #2850, #3415): every five minutes it works out the leagues
 * due C1, C2, the weekly digest or C4 (`CommissionerNoticesDue`, for every league), and queues one
 * LEAGUE_COMMISSIONER_NOTICES job per league due any, in one insert. It sends none itself: each job
 * (`CommissionerNotices.noticeLeague`) reads and sends its own league's. Which leagues are due is
 * worked out in the same reads however many leagues there are (#1255, #1336). Its root hands it
 * its due reads and the job starter only (architecture-rules §4).
 */

import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import type { DueNotifications } from './due-notifications-scheduler';
import { CommissionerNoticesDue, hearsAbout, type CommissionerNoticesDueDeps } from './commissioner-notices-due';
import { commissionerNoticesJob } from './commissioner-notices-job';

export interface CommissionerNoticesSweepDeps extends CommissionerNoticesDueDeps {
  /** The sweep's timer starts each league's notices (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
}

export class CommissionerNoticesSweep implements DueNotifications {
  private readonly due: CommissionerNoticesDue;

  constructor(private readonly deps: CommissionerNoticesSweepDeps) {
    this.due = new CommissionerNoticesDue(deps);
  }

  async queueDue(now: Date): Promise<void> {
    const run = this.due.runFor(now, null);
    const eventNotices = await this.due.eventNotices(run);
    const digests = await this.due.digests(run);
    const contestsNotOpen = await this.due.contestsNotOpen(run);
    const leagueIds = new Set([
      ...eventNotices.flatMap(({ untold }) => untold.map((league) => league.id)),
      // A league hearing of nothing coming up sends no digest, so it is queued no job for one.
      ...(digests === null ? [] : digests.due
        .filter((league) => digests.upcoming.some((set) => hearsAbout(digests.favorites, league.id, set.sportLeagueId)))
        .map((league) => league.id)),
      ...contestsNotOpen.map(({ league }) => league.id),
    ]);
    if (leagueIds.size === 0) return;
    await this.deps.jobs.enqueueAll([...leagueIds].map((leagueId) => commissionerNoticesJob(this.deps.jobs, leagueId)));
  }
}
