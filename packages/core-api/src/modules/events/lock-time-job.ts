/**
 * The job that works out one event's lock times (#3077): its payload, and the handlers that queue
 * it after a write to the event's starts. Its handler is `LockTimeService.refreshEventLocks`, which
 * reads the starts as they stand when the job runs. The dedupe key holds one such job waiting per
 * event, so a burst of writes queues one.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler, DomainEventHandlerContext } from '../domain-events/domain-event-handler';

export const RefreshEventLocksJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

function refreshLocks(sportEventId: string, { queue }: DomainEventHandlerContext) {
  return [queue.request(BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:${sportEventId}`,
  })];
}

/** A load, a new kickoff, a cancellation or a move of an event's games can move its Games' and slots' locks. */
export const refreshGamesChangedLocksHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_GAMES_CHANGED> = {
  key: 'refresh-games-changed-locks',
  queues: [BackgroundJobType.REFRESH_EVENT_LOCKS],
  jobs: (event, context) => refreshLocks(event.sportEventId, context),
};

/** New slot dates (from the events sync or from the slots' Games) can move the lock of a slot with no Game lock yet. */
export const refreshRescheduledSlotLocksHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOTS_RESCHEDULED> = {
  key: 'refresh-rescheduled-slot-locks',
  queues: [BackgroundJobType.REFRESH_EVENT_LOCKS],
  jobs: (event, context) => event.events.flatMap((rescheduled) => refreshLocks(rescheduled.sportEventId, context)),
};
