/**
 * The Premium preview notices sweep (#986, #2852, #3415): every five minutes it finds the leagues
 * due a reminder and not yet told, and whether any league's preview has ended, and queues the jobs
 * that act on them, all in one insert. It sends and moves nothing itself: each league's reminder
 * is a LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job (`PlanPreviewNotices.remindLeague`), and the move to
 * Free is the MOVE_ENDED_PLANS_TO_FREE job (`LeaguePlanService.moveEndedToFree`). Its root hands it
 * its due reads and the job starter only (architecture-rules §4).
 */

import type { LeagueRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailService } from '../email';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import type { DueNotifications } from './due-notifications-scheduler';
import { easternDayOf } from './overnight-day';
import { LOOKAHEAD_MS, reminderOf } from './plan-preview-notices';
import { planPreviewEndingJob } from './plan-preview-ending-job';
import { moveEndedPlansToFreeJob } from '../plans/move-ended-plans-job';

export interface PlanPreviewNoticesSweepDeps {
  leagues: Pick<LeagueRepository, 'findPlansEndingBetween' | 'hasEndedPlans'>;
  /** Every due league told, read once for the sweep (#1336). */
  email: Pick<EmailService, 'leaguesToldAbout'>;
  /** Reminders go at the overnight hour every scheduled league email uses. */
  readConfig: () => Pick<EmailConfig, 'weeklyDigestHour'>;
  /** The sweep's timer starts each job (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
}

export class PlanPreviewNoticesSweep implements DueNotifications {
  constructor(private readonly deps: PlanPreviewNoticesSweepDeps) {}

  /**
   * Queues one LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job per league due a reminder and not yet told,
   * and the MOVE_ENDED_PLANS_TO_FREE job while any league's preview has ended, in one insert.
   */
  async queueDue(now: Date): Promise<void> {
    const jobs: BackgroundJobRequest[] = [];
    try {
      jobs.push(...await this.reminders(now));
    } finally {
      // The move to Free never waits on the reminders: a reminder read that fails still queues it.
      jobs.push(...await this.ended(now));
      if (jobs.length > 0) await this.deps.jobs.enqueueAll(jobs);
    }
  }

  /** The reminder job of each league due one today and not yet told. */
  private async reminders(now: Date): Promise<BackgroundJobRequest[]> {
    const today = easternDayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (today === null) return [];
    const due = (await this.deps.leagues.findPlansEndingBetween(now, new Date(now.getTime() + LOOKAHEAD_MS)))
      .flatMap((league) => {
        const reminder = reminderOf(league, today);
        return reminder === null ? [] : [{ league, ...reminder }];
      });
    if (due.length === 0) return [];
    const told = await this.deps.email.leaguesToldAbout('LEAGUE_PLAN_PREVIEW_ENDING', due.map(({ league, days }) => ({ kind: EmailSubjectKind.LEAGUE_PLAN_RENEWAL, renewsAt: league.planRenewsAt, reminderDays: days })));
    return due
      .filter(({ league }, index) => !told[index].has(league.id))
      .map(({ league }) => planPreviewEndingJob(this.deps.jobs, league.id));
  }

  /** The move to Free, while any league's preview has ended. */
  private async ended(now: Date): Promise<BackgroundJobRequest[]> {
    return await this.deps.leagues.hasEndedPlans(now) ? [moveEndedPlansToFreeJob(this.deps.jobs)] : [];
  }
}
