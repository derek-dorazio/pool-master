/**
 * The end of a league's Premium preview period (#986, the #931 plan §3). Every league is
 * gifted Premium until its renewal date; its commissioners are reminded 30, 7 and 1 days before,
 * and once the date has passed the league moves to Free, with no grace period.
 *
 * Its sweep (`PlanPreviewNoticesSweep`, on a `DueNotificationsScheduler`) queues one
 * LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job per league due a reminder every five minutes (#2852), and
 * this class, the job's handler, sends it. Reminders go
 * once the overnight hour (EMAIL_CONFIG.weeklyDigestHour, 3am Eastern by default) has come, on the
 * day that is 30, 7 or 1 days, counted in US Eastern dates, before the renewal date. A league that
 * missed one (its sweep was down, or a root admin set the date sooner) gets only the most urgent
 * one due, saying the days really left. Each reminder goes once per league and renewal date, its
 * outbox idempotency key being the date, the reminder and the league, so a root admin extending
 * the gift starts the reminders over for the new date. The move to Free is a job of its own
 * (MOVE_ENDED_PLANS_TO_FREE, #3415), which the same sweep queues while any league's date has passed.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { EmailTemplateDefinitionReader, LeagueRepository, UserRepository } from '@poolmaster/shared/db';
import { DAY_MS, EmailSubjectKind, LeaguePlan, PlanCap, type EmailTemplateDefinitionOf, type League, type User, formatPersonName } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import {
  emailRecipientOf,
  buildLeaguePlanUrl,
  type EmailService,
} from '../email';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { easternDateOf, easternDayOf } from '../../core/eastern-day';
import { errorMessage } from '../../core/error-message';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

type PlanPreviewEnding = EmailTemplateDefinitionOf<'LEAGUE_PLAN_PREVIEW_ENDING'>;

/** The latest renewal date the first reminder can be due for at `now`, a day over to cover US Eastern dates. */
export function remindersLookTo(template: PlanPreviewEnding, now: Date): Date {
  return new Date(now.getTime() + (Math.max(...template.reminderDaysBefore) + 1) * DAY_MS);
}

/** The reminders' handler: one league's job (#2852). The sweep is `PlanPreviewNoticesSweep`. */
export interface PlanPreviewNoticeDeps {
  /** How many days before the end each reminder goes (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  /** The league's commissioners, whom the reminder goes to. */
  users: Pick<UserRepository, 'findActiveCommissioners'>;
  leagues: Pick<LeagueRepository, 'findWithPlanEndingBetween'>;
  /** The reminder says what Free allows. */
  planEntitlements: Pick<PlanEntitlementsService, 'forPlan'>;
  /** A league's job asks after its own league only (#2967). */
  email: Pick<EmailService, 'sendMany' | 'toldAbout'>;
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
export function reminderOf(template: PlanPreviewEnding, league: Pick<League, 'planRenewsAt'>, today: string): { days: number; daysLeft: number } | null {
  const daysLeft = daysBetween(today, easternDateOf(league.planRenewsAt));
  const days = reminderFor(template, daysLeft);
  return days === null ? null : { days, daysLeft };
}

/** The most urgent reminder due `daysLeft` days before the end, or null for none. */
function reminderFor(template: PlanPreviewEnding, daysLeft: number): number | null {
  if (daysLeft < 1) return null;
  const due = template.reminderDaysBefore.filter((days) => days >= daysLeft);
  return due.length === 0 ? null : Math.min(...due);
}

export class PlanPreviewNotices {
  constructor(private readonly deps: PlanPreviewNoticeDeps) {}

  /**
   * One league's reminder, the LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job (#2852): the most urgent one
   * due today, to its commissioners, unless it has gone already. A league no longer due one (its
   * date moved, it is on Free or no longer active, or it was told) leaves no row.
   */
  async remindLeague(leagueId: string, now: Date): Promise<BackgroundJobAnswer> {
    const today = easternDayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (today === null) return DISCARD_BACKGROUND_JOB;
    const template = this.deps.emailTemplateDefinitions.definitionOf('LEAGUE_PLAN_PREVIEW_ENDING');
    // Still active, not on Free and ending within the window, as the sweep found it.
    const league = await this.deps.leagues.findWithPlanEndingBetween(leagueId, now, remindersLookTo(template, now));
    if (league === null) return DISCARD_BACKGROUND_JOB;
    const reminder = reminderOf(template, league, today);
    if (reminder === null) return DISCARD_BACKGROUND_JOB;
    // Only this league's own reminder, the subject its send records, never every league told (#2967).
    const [told] = await this.deps.email.toldAbout('LEAGUE_PLAN_PREVIEW_ENDING', [{ kind: EmailSubjectKind.LEAGUE_PLAN_RENEWAL, leagueId: league.id, renewsAt: league.planRenewsAt, reminderDays: reminder.days }]);
    if (told) return DISCARD_BACKGROUND_JOB;
    let commissioners: User[];
    try {
      commissioners = await this.deps.users.findActiveCommissioners(league.id);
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

  private async send(league: League, daysLeft: number, days: number, commissioners: readonly User[]): Promise<void> {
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
