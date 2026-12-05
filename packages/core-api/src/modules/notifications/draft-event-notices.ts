/**
 * "Event still in draft" (#845, catalog row G1): a draft is invisible to commissioners, so no
 * league can build a contest on it. Once its next slot to start (`nextSlotToStart`, #2049) is
 * within 7 days, every active root admin is told what it still needs before release, once a day
 * until it is released or has no slot left to start: a late release still serves the slots ahead.
 *
 * Its sweep (`DueNotificationsScheduler`) calls `queueDue` every five minutes. The outbox
 * idempotency key is the event, its next slot's start, the whole days left until then and the
 * person, so each day's email is queued once and the next day's is a new one.
 */

import { eventNameLabel } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRepository, UserRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, nextSlotToStart, SportEventStatus, type SportEvent, type User } from '@poolmaster/shared/domain';
import { emailRecipientOf, buildSportEventAdminUrl, type EmailService } from '../email';
import type { DueNotifications } from './due-notifications-scheduler';
import type { SportEventService } from '../events/service';
import { errorMessage } from '../../core/error-message';

const DAY_MS = 24 * 60 * 60_000;
/** G1 starts this many days before an event's next slot to start. */
const WARN_DAYS = 7;

export interface DraftEventNoticeDeps {
  sportEvents: Pick<SportEventRepository, 'findAll' | 'findSlots'>;
  /** What each draft event still needs before it can be released. */
  releaseReadiness: Pick<SportEventService, 'releaseBlockersOf'>;
  users: Pick<UserRepository, 'findActiveRootAdmins'>;
  email: Pick<EmailService, 'send'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

export class DraftEventNotices implements DueNotifications {
  constructor(private readonly deps: DraftEventNoticeDeps) {}

  async queueDue(now: Date): Promise<void> {
    const warnUntil = new Date(now.getTime() + WARN_DAYS * DAY_MS);
    const candidates = await this.deps.sportEvents.findAll({
      statuses: [SportEventStatus.DRAFT],
      slotStillToStartWithin: { after: now, by: warnUntil },
    });
    if (candidates.length === 0) return;
    const slotsByEvent = await this.deps.sportEvents.findSlots(candidates.map((event) => event.id));
    const drafts = candidates.flatMap((sportEvent) => {
      const nextStart = nextSlotToStart(slotsByEvent.get(sportEvent.id) ?? [], sportEvent, now);
      return nextStart !== null && nextStart.getTime() <= warnUntil.getTime() ? [{ sportEvent, nextStart }] : [];
    });
    if (drafts.length === 0) return;
    const rootAdmins = await this.deps.users.findActiveRootAdmins();
    for (const { sportEvent, nextStart } of drafts) {
      try {
        await this.queueOne(sportEvent, nextStart, rootAdmins, now);
      } catch (error) {
        this.deps.logger?.error({
          action: 'email.eventStillDraft.failed',
          data: { sportEventId: sportEvent.id, error: errorMessage(error) },
        }, 'Failed to queue the event still in draft email');
      }
    }
  }

  private async queueOne(
    sportEvent: SportEvent,
    nextStart: Date,
    rootAdmins: User[],
    now: Date,
  ): Promise<void> {
    const daysLeft = Math.ceil((nextStart.getTime() - now.getTime()) / DAY_MS);
    const stillNeeded = await this.deps.releaseReadiness.releaseBlockersOf(sportEvent.id);
    const eventAdminUrl = buildSportEventAdminUrl(this.deps.appBaseUrl, sportEvent);
    for (const user of rootAdmins) {
      await this.deps.email.send('EVENT_STILL_DRAFT', {
        to: emailRecipientOf(user),
        about: { kind: EmailSubjectKind.EVENT_COUNTDOWN, sportEventId: sportEvent.id, startsAt: nextStart, daysLeft },
        data: {
          firstName: user.firstName || user.username,
          eventName: eventNameLabel(sportEvent),
          startsAt: nextStart,
          daysLeft,
          stillNeeded,
          eventAdminUrl,
        },
      });
    }
  }
}
