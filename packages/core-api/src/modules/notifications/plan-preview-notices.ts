/**
 * The end of a league's Premium preview period (#986, the #931 plan §3). Every league is
 * gifted Premium until its renewal date; its commissioners are reminded 30, 7 and 1 days before,
 * and once the date has passed the league moves to Free, with no grace period.
 *
 * Its sweep (`DueNotificationsScheduler`) calls `queueDue` every five minutes, and queues one
 * LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job per league due a reminder (#2852), which sends it. Reminders go
 * once the overnight hour (EMAIL_CONFIG.weeklyDigestHour, 3am Eastern by default) has come, on the
 * day that is 30, 7 or 1 days, counted in US Eastern dates, before the renewal date. A league that
 * missed one (its sweep was down, or a root admin set the date sooner) gets only the most urgent
 * one due, saying the days really left. Each reminder goes once per league and renewal date, its
 * outbox idempotency key being the date, the reminder and the league, so a root admin extending
 * the gift starts the reminders over for the new date. The move to Free follows the reminders on
 * every sweep.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, LeaguePlan, PlanCap, type League, type User, formatPersonName } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import {
  emailRecipientOf,
  buildLeaguePlanUrl,
  PLAN_PREVIEW_REMINDER_DAYS,
  type EmailService,
  type PlanPreviewReminderDays,
} from '../email';
import type { DueNotifications } from './due-notifications-scheduler';
import type { LeaguePlanService } from '../plans/league-plan-service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { activeCommissionersByLeague, type LeagueMemberDeps } from './league-members';
import { easternDateOf, easternDayOf } from './overnight-day';
import { errorMessage } from '../../core/error-message';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { planPreviewEndingJob } from './plan-preview-ending-job';

const DAY_MS = 24 * 60 * 60_000;
/** Far enough ahead to cover every renewal date the first reminder is due for, in US Eastern dates. */
const LOOKAHEAD_MS = (Math.max(...PLAN_PREVIEW_REMINDER_DAYS) + 1) * DAY_MS;

export interface PlanPreviewNoticeDeps extends LeagueMemberDeps {
  leagues: Pick<LeagueRepository, 'findPlansEndingBetween'>;
  /** Where the sweep queues each league's reminder (#2852). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  plans: Pick<LeaguePlanService, 'moveEndedToFree'>;
  /** The reminder says what Free allows. */
  planEntitlements: Pick<PlanEntitlementsService, 'forPlan'>;
  /** The sweep reads every due league told at once; a league's job asks after its own league only (#2967). */
  email: Pick<EmailService, 'sendMany' | 'toldAbout' | 'leaguesToldAbout'>;
  /** Reminders go at the overnight hour every scheduled league email uses. */
  readConfig: () => Pick<EmailConfig, 'weeklyDigestHour'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/** Whole days from one YYYY-MM-DD date to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);
}

/** The league's reminder due on `today` (a US Eastern date), with the days really left, or null for none. */
function reminderOf(league: Pick<League, 'planRenewsAt'>, today: string): { days: PlanPreviewReminderDays; daysLeft: number } | null {
  const daysLeft = daysBetween(today, easternDateOf(league.planRenewsAt));
  const days = reminderFor(daysLeft);
  return days === null ? null : { days, daysLeft };
}

/** The most urgent reminder due `daysLeft` days before the end, or null for none. */
function reminderFor(daysLeft: number): PlanPreviewReminderDays | null {
  if (daysLeft < 1) return null;
  return [...PLAN_PREVIEW_REMINDER_DAYS].reverse().find((days) => days >= daysLeft) ?? null;
}


export class PlanPreviewNotices implements DueNotifications {
  constructor(private readonly deps: PlanPreviewNoticeDeps) {}

  /** The reminders due, then every league whose preview period has ended moves to Free. */
  async queueDue(now: Date): Promise<void> {
    try {
      await this.remind(now);
    } finally {
      await this.deps.plans.moveEndedToFree(now);
    }
  }

  /**
   * Queues one LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job per league due a reminder and not yet told
   * (#2852), in one insert, and sends none itself. Every due league's told check is read once for
   * the sweep (#1336).
   */
  private async remind(now: Date): Promise<void> {
    const today = easternDayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (today === null) return;
    const due = (await this.deps.leagues.findPlansEndingBetween(now, new Date(now.getTime() + LOOKAHEAD_MS)))
      .flatMap((league) => {
        const reminder = reminderOf(league, today);
        return reminder === null ? [] : [{ league, ...reminder }];
      });
    if (due.length === 0) return;
    const told = await this.deps.email.leaguesToldAbout('LEAGUE_PLAN_PREVIEW_ENDING', due.map(({ league, days }) => ({ kind: EmailSubjectKind.LEAGUE_PLAN_RENEWAL, renewsAt: league.planRenewsAt, reminderDays: days })));
    const untold = due.filter(({ league }, index) => !told[index].has(league.id));
    if (untold.length === 0) return;
    // The preview notices sweep's timer starts each league's reminder (a sweep holds the job starter, #3152).
    await this.deps.jobs.enqueueAll(untold.map(({ league }) => planPreviewEndingJob(this.deps.jobs, league.id)));
  }

  /**
   * One league's reminder, the LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job (#2852): the most urgent one
   * due today, to its commissioners, unless it has gone already. A league no longer due one (its
   * date moved, it is on Free or no longer active, or it was told) leaves no row.
   */
  async remindLeague(leagueId: string, now: Date): Promise<BackgroundJobAnswer> {
    const today = easternDayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (today === null) return DISCARD_BACKGROUND_JOB;
    // Still active, not on Free and ending within the window, as the sweep found it.
    const league = (await this.deps.leagues.findPlansEndingBetween(now, new Date(now.getTime() + LOOKAHEAD_MS), [leagueId])).at(0);
    if (league === undefined) return DISCARD_BACKGROUND_JOB;
    const reminder = reminderOf(league, today);
    if (reminder === null) return DISCARD_BACKGROUND_JOB;
    // Only this league's own reminder, the subject its send records, never every league told (#2967).
    const [told] = await this.deps.email.toldAbout('LEAGUE_PLAN_PREVIEW_ENDING', [{ kind: EmailSubjectKind.LEAGUE_PLAN_RENEWAL, leagueId: league.id, renewsAt: league.planRenewsAt, reminderDays: reminder.days }]);
    if (told) return DISCARD_BACKGROUND_JOB;
    let commissioners: User[];
    try {
      commissioners = (await activeCommissionersByLeague(this.deps, [league.id])).get(league.id) ?? [];
      await this.send(league, reminder.daysLeft, reminder.days, commissioners);
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.planPreviewEnding.failed',
        data: { leagueId: league.id, days: reminder.days, error: errorMessage(error) },
      }, 'Failed to queue the Premium preview period ending email');
      throw error;
    }
    return { changedCount: commissioners.length, result: { reminderDays: reminder.days, daysLeft: reminder.daysLeft } };
  }

  private async send(league: League, daysLeft: number, days: PlanPreviewReminderDays, commissioners: readonly User[]): Promise<void> {
    const free = this.deps.planEntitlements.forPlan(LeaguePlan.FREE).caps;
    const planUrl = buildLeaguePlanUrl(this.deps.appBaseUrl, league.leagueCode);
    // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
    // never leaves the reminder told to some and the rest lost to the told check.
    await this.deps.email.sendMany('LEAGUE_PLAN_PREVIEW_ENDING', commissioners.map((user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.LEAGUE_PLAN_RENEWAL, leagueId: league.id, renewsAt: league.planRenewsAt, reminderDays: days },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        daysLeft,
        endsAt: league.planRenewsAt,
        freeEntriesPerContest: free[PlanCap.ENTRIES_PER_CONTEST],
        freeSportsLeaguesPerYear: free[PlanCap.SPORTS_LEAGUES_PER_YEAR],
        planUrl,
      },
    })));
  }
}
