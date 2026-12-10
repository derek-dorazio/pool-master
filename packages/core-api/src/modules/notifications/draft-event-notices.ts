/**
 * "Event still in draft" (#845, catalog row G1): a draft is invisible to commissioners, so no
 * league can build a contest on it. Once its next slot to start (`nextSlotToStart`, #2049) is
 * within 7 days, every active root admin is told what it still needs before release, once a day
 * until it is released or has no slot left to start: a late release still serves the slots ahead.
 *
 * Its sweep (`DueNotificationsScheduler`) calls `queueDue` every five minutes. The sweep only finds
 * the drafts due a warning and queues one SPORT_EVENT_STILL_DRAFT_EMAILS job per draft and day
 * (#2917); each job reads its event again and tells the root admins (`noticeEvent`). The outbox
 * idempotency key is the event, its next slot's start, the whole days left until then and the
 * person, so each day's email is queued once and the next day's is a new one.
 */

import { eventNameLabel } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRepository, UserRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, nextSlotToStart, SportEventStatus, type SportEvent } from '@poolmaster/shared/domain';
import { emailRecipientOf, buildSportEventAdminUrl, type EmailService } from '../email';
import type { DueNotifications } from './due-notifications-scheduler';
import type { SportEventService } from '../events/service';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { errorMessage } from '../../core/error-message';
import { sportEventStillDraftEmailsJob } from './draft-event-notices-job';

const DAY_MS = 24 * 60 * 60_000;

/** The subject of a draft's warning today: the event, its next slot's start and the whole days left. */
function warningAbout({ sportEvent, nextStart }: { sportEvent: SportEvent; nextStart: Date }, now: Date) {
  const daysLeft = Math.ceil((nextStart.getTime() - now.getTime()) / DAY_MS);
  return { kind: EmailSubjectKind.EVENT_COUNTDOWN, sportEventId: sportEvent.id, startsAt: nextStart, daysLeft } as const;
}
/** G1 starts this many days before an event's next slot to start. */
const WARN_DAYS = 7;

export interface DraftEventNoticeDeps {
  sportEvents: Pick<SportEventRepository, 'findAll' | 'findByIds' | 'findSlots'>;
  /** What each draft event still needs before it can be released. */
  releaseReadiness: Pick<SportEventService, 'releaseBlockersOf'>;
  users: Pick<UserRepository, 'findActiveRootAdmins'>;
  email: Pick<EmailService, 'send' | 'toldAbout'>;
  /** Where the sweep queues each draft's warning (#2917). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

export class DraftEventNotices implements DueNotifications {
  constructor(private readonly deps: DraftEventNoticeDeps) {}

  /**
   * The sweep: queues one SPORT_EVENT_STILL_DRAFT_EMAILS job per draft whose next slot starts
   * within the warning window (#2917), in one insert, and tells no one itself. A draft whose job
   * for the day is still waiting queues nothing more, and a draft told today queues no job at all:
   * every due draft's told check is one read for the sweep.
   */
  async queueDue(now: Date): Promise<void> {
    const due = await this.draftsDue(now, {});
    if (due.length === 0) return;
    const told = await this.deps.email.toldAbout('EVENT_STILL_DRAFT', due.map((draft) => warningAbout(draft, now)));
    const drafts = due.filter((_draft, index) => !told[index]);
    if (drafts.length === 0) return;
    const day = now.toISOString().slice(0, 10);
    // poolmaster-allow-direct-job: the draft event notices sweep's timer starts each draft's warning
    const queuedCount = await this.deps.jobs.enqueueAll(drafts.map(({ sportEvent }) => sportEventStillDraftEmailsJob(this.deps.jobs, sportEvent.id, day)));
    this.deps.logger?.debug({ action: 'email.eventStillDraft.swept', data: { dueCount: drafts.length, queuedCount } }, 'Draft event notices sweep queued its drafts');
  }

  /**
   * One draft's warning, the SPORT_EVENT_STILL_DRAFT_EMAILS job (#2917): reads the event again
   * and, while it is still a draft whose next slot starts within the window, tells every active
   * root admin what it still needs. An event released, with no slot ahead in the window, or told
   * already today, leaves no row. A root admin whose email cannot be queued does not stop the
   * others; the job then throws the first error, logged, and its handler fails it for good. The next
   * sweep queues the next try.
   */
  async noticeEvent(sportEventId: string, now: Date): Promise<BackgroundJobAnswer> {
    try {
      const draft = (await this.draftsDue(now, { sportEventId })).at(0);
      if (draft === undefined) return DISCARD_BACKGROUND_JOB;
      const rootAdmins = await this.deps.users.findActiveRootAdmins();
      if (rootAdmins.length === 0) return DISCARD_BACKGROUND_JOB;
      const about = warningAbout(draft, now);
      const { daysLeft } = about;
      // Today's warning went already: the sweep finds the draft every five minutes all day.
      const told = (await this.deps.email.toldAbout('EVENT_STILL_DRAFT', [about])).at(0) === true;
      if (told) return DISCARD_BACKGROUND_JOB;
      const stillNeeded = await this.deps.releaseReadiness.releaseBlockersOf(sportEventId);
      const eventAdminUrl = buildSportEventAdminUrl(this.deps.appBaseUrl, draft.sportEvent);
      // Every root admin is tried; the count is of the emails actually queued.
      let sent = 0;
      let failure: { error: unknown } | null = null;
      for (const user of rootAdmins) {
        try {
          await this.deps.email.send('EVENT_STILL_DRAFT', {
            to: emailRecipientOf(user),
            about,
            data: {
              firstName: user.firstName || user.username,
              eventName: eventNameLabel(draft.sportEvent),
              startsAt: draft.nextStart,
              daysLeft,
              stillNeeded,
              eventAdminUrl,
            },
          });
          sent += 1;
        } catch (error) {
          failure ??= { error };
        }
      }
      if (failure !== null) throw failure.error;
      return { changedCount: sent };
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.eventStillDraft.failed',
        data: { sportEventId, error: errorMessage(error) },
      }, 'Failed to queue the event still in draft email');
      throw error;
    }
  }

  /**
   * The drafts whose next slot to start is within the warning window at `now`, each with that
   * start: every one for the sweep, or the one event a job is about.
   */
  private async draftsDue(now: Date, of: { sportEventId?: string }): Promise<Array<{ sportEvent: SportEvent; nextStart: Date }>> {
    const warnUntil = new Date(now.getTime() + WARN_DAYS * DAY_MS);
    const candidates = of.sportEventId === undefined
      ? await this.deps.sportEvents.findAll({
        statuses: [SportEventStatus.DRAFT],
        slotStillToStartWithin: { after: now, by: warnUntil },
      })
      : (await this.deps.sportEvents.findByIds([of.sportEventId])).filter((sportEvent) => sportEvent.status === SportEventStatus.DRAFT);
    if (candidates.length === 0) return [];
    const slotsByEvent = await this.deps.sportEvents.findSlots(candidates.map((event) => event.id));
    return candidates.flatMap((sportEvent) => {
      const nextStart = nextSlotToStart(slotsByEvent.get(sportEvent.id) ?? [], sportEvent, now);
      return nextStart !== null && nextStart.getTime() <= warnUntil.getTime() ? [{ sportEvent, nextStart }] : [];
    });
  }
}
