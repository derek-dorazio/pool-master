/**
 * The job that looks again at the entry reminders of one event's open and live contests (18.C): its
 * payload, the request a write that may open a slot's pick window makes, and the handlers that
 * collect it. A slot's window opens once its matchups are known (`slotPickWindow`), which the
 * write placing or pairing its games, or a result sending a team on to it, decides; the reminder
 * sweep then sends that slot's window-opened notice on its next pass. Its handler only marks the
 * contests due (`ContestRepository.recheckReminders`, one statement). The dedupe key holds one such
 * job waiting per event, so a burst of game writes queues one.
 *
 * Its sibling, RECHECK_ALL_REMINDERS (#1366), marks every open and live contest due when a root
 * admin changes the entry reminder hours: each contest's next reminder time was worked out from
 * the old hours, so one added earlier than those stored would otherwise never be sent.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobOutcome, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ContestRepository } from '@poolmaster/shared/db';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RecheckEventRemindersJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

type RecheckEventRemindersJobPayload = z.infer<typeof RecheckEventRemindersJobPayloadSchema>;

/** The job looking again at the event's contests' reminders, due at once. */
function recheckEventRemindersJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.RECHECK_EVENT_REMINDERS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.RECHECK_EVENT_REMINDERS}:${sportEventId}`,
  });
}

/** A load, a pairing or a move of an event's games can make a slot's matchups known. */
export const recheckRemindersOnGamesChangedHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_GAMES_CHANGED> = {
  key: 'recheck-event-reminders',
  queues: [BackgroundJobType.RECHECK_EVENT_REMINDERS],
  jobs: (event, { queue }) => [recheckEventRemindersJob(queue, event.sportEventId)],
};

/**
 * A slot dated, or moved earlier or later (#2689): its contests' next reminder is worked out from
 * its start, and a slot with no start had none. One job per event, however many of its slots moved.
 */
export const recheckRemindersOnSlotsRescheduledHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOTS_RESCHEDULED> = {
  key: 'recheck-event-reminders-for-rescheduled-slots',
  queues: [BackgroundJobType.RECHECK_EVENT_REMINDERS],
  jobs: (event, { queue }) => event.events.map(({ sportEventId }) => recheckEventRemindersJob(queue, sportEventId)),
};

/** A decided game sends its winner on, which can fill the last side of a later slot's game. */
export const recheckRemindersOnGameDecidedHandler: DomainEventHandler<typeof DomainEventType.GAME_DECIDED> = {
  key: 'recheck-event-reminders-for-decided-game',
  queues: [BackgroundJobType.RECHECK_EVENT_REMINDERS],
  jobs: (event, { queue }) => [recheckEventRemindersJob(queue, event.sportEventId)],
};

/**
 * The RECHECK_EVENT_REMINDERS job's handler: marks the event's open and live contests due for the
 * reminder sweep now. It reports no count: the sweep, not the job, decides what is sent.
 */
export function recheckEventRemindersJobHandler(contests: Pick<ContestRepository, 'recheckReminders'>, now: () => Date = () => new Date()) {
  return async (payload: RecheckEventRemindersJobPayload): Promise<BackgroundJobOutcome> => {
    await contests.recheckReminders({ sportEventId: payload.sportEventId }, now());
    return { changedCount: 0 };
  };
}

export const RecheckAllRemindersJobPayloadSchema = z.object({});

/** New reminder hours: every open and live contest's next reminder is worked out again, one job waiting at most. */
export const recheckAllRemindersHandler: DomainEventHandler<typeof DomainEventType.ENTRY_REMINDER_HOURS_CHANGED> = {
  key: 'recheck-all-reminders',
  queues: [BackgroundJobType.RECHECK_ALL_REMINDERS],
  jobs: (_event, { queue }) => [queue.request(BackgroundJobType.RECHECK_ALL_REMINDERS, {}, {
    dedupeKey: BackgroundJobType.RECHECK_ALL_REMINDERS,
  })],
};

/**
 * The RECHECK_ALL_REMINDERS job's handler: marks every open and live contest due for the reminder
 * sweep now, in one statement. The sweep works each one's next reminder out from the new hours.
 */
export function recheckAllRemindersJobHandler(contests: Pick<ContestRepository, 'recheckReminders'>, now: () => Date = () => new Date()) {
  return async (): Promise<BackgroundJobOutcome> => {
    await contests.recheckReminders({ everyOpenContest: true }, now());
    return { changedCount: 0 };
  };
}
