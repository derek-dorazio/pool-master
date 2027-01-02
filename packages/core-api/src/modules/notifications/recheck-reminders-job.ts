/**
 * The job that looks again at entry reminders (18.C, #1366, #4551): one type, whose payload says
 * which open and live contests it marks due for the reminder sweep, one event's or every one. A
 * write that may open a slot's pick window asks for its event's: a slot's window opens once its
 * matchups are known (`slotPickWindow`), which the write placing or pairing its games, or a result
 * sending a team on to it, decides, and the sweep then sends that slot's window-opened notice on its
 * next pass. A root admin changing the entry reminder hours asks for all: each contest's next
 * reminder time was worked out from the old hours, so one added earlier than those stored would
 * otherwise never be sent. The handler only marks the contests due, in one statement. The dedupe key
 * holds one such job waiting per event, and one for all, so a burst of game writes queues one.
 */

import type { Clock } from '../../core/clock';
import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobOutcome, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ContestRepository } from '@poolmaster/shared/db';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/** Which open and live contests one run marks due. */
export const RecheckRemindersOf = {
  EVENT: 'EVENT',
  ALL_CONTESTS: 'ALL_CONTESTS',
} as const;

export const RecheckRemindersJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(RecheckRemindersOf.EVENT), sportEventId: z.string().min(1) }),
  z.object({ of: z.literal(RecheckRemindersOf.ALL_CONTESTS) }),
]);

type RecheckRemindersJobPayload = z.infer<typeof RecheckRemindersJobPayloadSchema>;

/** The job looking again at the event's contests' reminders, due at once. */
function recheckEventRemindersJob(jobs: JobRequests, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.RECHECK_REMINDERS, { of: RecheckRemindersOf.EVENT, sportEventId }, {
    dedupeKey: `${BackgroundJobType.RECHECK_REMINDERS}:${sportEventId}`,
  });
}

/** A load, a pairing or a move of an event's games can make a slot's matchups known. */
export const recheckRemindersOnGamesChangedHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_GAMES_CHANGED> = {
  key: 'recheck-event-reminders',
  queues: [BackgroundJobType.RECHECK_REMINDERS],
  jobs: (event, { queue }) => [recheckEventRemindersJob(queue, event.sportEventId)],
};

/**
 * Locks set or moved (#3078): a contest's next reminder counts down to its lock, so it is worked
 * out again once the lock-time writer has written the new lock, never from a start before it has.
 */
export const recheckRemindersOnLocksMovedHandler: DomainEventHandler<typeof DomainEventType.CONTEST_LOCKS_MOVED> = {
  key: 'recheck-event-reminders-for-moved-locks',
  queues: [BackgroundJobType.RECHECK_REMINDERS],
  jobs: (event, { queue }) => [recheckEventRemindersJob(queue, event.sportEventId)],
};

/** A decided game sends its winner on, which can fill the last side of a later slot's game. */
export const recheckRemindersOnGameDecidedHandler: DomainEventHandler<typeof DomainEventType.GAME_DECIDED> = {
  key: 'recheck-event-reminders-for-decided-game',
  queues: [BackgroundJobType.RECHECK_REMINDERS],
  jobs: (event, { queue }) => [recheckEventRemindersJob(queue, event.sportEventId)],
};

/** New reminder hours: every open and live contest's next reminder is worked out again, one job waiting at most. */
export const recheckAllRemindersHandler: DomainEventHandler<typeof DomainEventType.ENTRY_REMINDER_HOURS_CHANGED> = {
  key: 'recheck-all-reminders',
  queues: [BackgroundJobType.RECHECK_REMINDERS],
  jobs: (_event, { queue }) => [queue.request(BackgroundJobType.RECHECK_REMINDERS, { of: RecheckRemindersOf.ALL_CONTESTS }, {
    dedupeKey: BackgroundJobType.RECHECK_REMINDERS,
  })],
};

/**
 * The RECHECK_REMINDERS job's handler: marks the contests its payload names due for the reminder
 * sweep now. It reports no count: the sweep, not the job, decides what is sent.
 */
export function recheckRemindersJobHandler(
  contests: Pick<ContestRepository, 'recheckRemindersOnEvent' | 'recheckRemindersOfOpenContests'>,
  now: Clock,
) {
  return async (payload: RecheckRemindersJobPayload): Promise<BackgroundJobOutcome> => {
    switch (payload.of) {
      case RecheckRemindersOf.EVENT:
        await contests.recheckRemindersOnEvent(payload.sportEventId, now());
        break;
      case RecheckRemindersOf.ALL_CONTESTS:
        await contests.recheckRemindersOfOpenContests(now());
        break;
    }
    return { changedCount: 0 };
  };
}
