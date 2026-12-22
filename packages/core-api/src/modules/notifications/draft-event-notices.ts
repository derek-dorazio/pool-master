/**
 * "Event still in draft" (#845, catalog row G1): a draft is invisible to commissioners, so no
 * league can build a contest on it. Once its next slot to start (`nextSlotToStart`, #2049) is
 * within 7 days, every active root admin is told what it still needs before release, once a day
 * until it is released or has no slot left to start: a late release still serves the slots ahead.
 *
 * Its sweep (`DraftEventNoticesSweep`, on a `DueNotificationsScheduler`) runs every five minutes,
 * only finds the drafts due a warning and queues one SPORT_EVENT_STILL_DRAFT_EMAILS job per draft
 * and day (#2917); each job, this class, reads its event again and tells the root admins
 * (`noticeEvent`). The outbox
 * idempotency key is the event, its next slot's start, the whole days left until then and the
 * person, so each day's email is queued once and the next day's is a new one.
 */

import { eventNameLabel } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRepository, SportLeagueRepository, UserRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, nextSlotToStart, SportEventStatus, type SportEvent } from '@poolmaster/shared/domain';
import { emailRecipientOf, buildSportEventAdminUrl, type EmailService } from '../email';
import type { SportEventService } from '../events/service';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { errorMessage } from '../../core/error-message';

const DAY_MS = 24 * 60 * 60_000;

/** The subject of a draft's warning today: the event, its next slot's start and the whole days left. */
export function warningAbout({ sportEvent, nextStart }: { sportEvent: SportEvent; nextStart: Date }, now: Date) {
  const daysLeft = Math.ceil((nextStart.getTime() - now.getTime()) / DAY_MS);
  return { kind: EmailSubjectKind.EVENT_COUNTDOWN, sportEventId: sportEvent.id, startsAt: nextStart, daysLeft } as const;
}
/** G1 starts this many days before an event's next slot to start. */
const WARN_DAYS = 7;

/** The reads that find the drafts due a warning: the sweep's for every draft, a job's for its own. */
export interface DraftsDueDeps {
  sportEvents: Pick<SportEventRepository, 'findDraftsWithSlotStartingWithin' | 'findByIds' | 'findSlots'>;
  /** Each draft's sport league's time zone, which a day-only start's day is read in (#3097). */
  sportLeagues: Pick<SportLeagueRepository, 'findByIds'>;
}

/**
 * The drafts whose next slot to start is within the warning window at `now`, each with that
 * start: every one for the sweep, or the one event a job is about.
 */
export async function draftsDue(deps: DraftsDueDeps, now: Date, of: { sportEventId?: string }): Promise<Array<{ sportEvent: SportEvent; nextStart: Date }>> {
  const warnUntil = new Date(now.getTime() + WARN_DAYS * DAY_MS);
  const candidates = of.sportEventId === undefined
    ? await deps.sportEvents.findDraftsWithSlotStartingWithin(now, warnUntil)
    : (await deps.sportEvents.findByIds([of.sportEventId])).filter((sportEvent) => sportEvent.status === SportEventStatus.DRAFT);
  if (candidates.length === 0) return [];
  const [slotsByEvent, sportLeagues] = await Promise.all([
    deps.sportEvents.findSlots(candidates.map((event) => event.id)),
    deps.sportLeagues.findByIds([...new Set(candidates.map((event) => event.sportLeagueId))]),
  ]);
  const timeZoneOf = new Map(sportLeagues.map((league) => [league.id, league.timeZone]));
  return candidates.flatMap((sportEvent) => {
    const timeZone = timeZoneOf.get(sportEvent.sportLeagueId);
    if (timeZone === undefined) return [];
    const nextStart = nextSlotToStart(slotsByEvent.get(sportEvent.id) ?? [], sportEvent, timeZone, now);
    return nextStart !== null && nextStart.getTime() <= warnUntil.getTime() ? [{ sportEvent, nextStart }] : [];
  });
}

/** One draft's warning, the SPORT_EVENT_STILL_DRAFT_EMAILS job's handler (#2917). The sweep is `DraftEventNoticesSweep`. */
export interface DraftEventNoticeDeps extends DraftsDueDeps {
  /** What each draft event still needs before it can be released. */
  releaseReadiness: Pick<SportEventService, 'releaseBlockersOf'>;
  users: Pick<UserRepository, 'findActiveRootAdmins'>;
  email: Pick<EmailService, 'sendMany' | 'toldAbout'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

export class DraftEventNotices {
  constructor(private readonly deps: DraftEventNoticeDeps) {}

  /**
   * One draft's warning, the SPORT_EVENT_STILL_DRAFT_EMAILS job (#2917): reads the event again
   * and, while it is still a draft whose next slot starts within the window, tells every active
   * root admin what it still needs. An event released, with no slot ahead in the window, or told
   * already today, leaves no row. The admins' emails are written in one write, so a failure
   * records none of them: the job throws it, logged, and its handler fails it for good, and the
   * next sweep's try tells every admin (#3003).
   */
  async noticeEvent(sportEventId: string, now: Date): Promise<BackgroundJobAnswer> {
    try {
      const draft = (await draftsDue(this.deps, now, { sportEventId })).at(0);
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
      // Every root admin's email in one write (#3003): either all are recorded or none is, so a
      // failure never leaves the warning told to some admins and the rest lost to the told check.
      const states = await this.deps.email.sendMany('EVENT_STILL_DRAFT', rootAdmins.map((user) => ({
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
      })));
      return { changedCount: states.filter((state) => state.created).length };
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.eventStillDraft.failed',
        data: { sportEventId, error: errorMessage(error) },
      }, 'Failed to queue the event still in draft email');
      throw error;
    }
  }
}
