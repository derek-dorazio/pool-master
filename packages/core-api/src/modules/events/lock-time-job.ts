/**
 * The job that works out one event's lock times (#3077). Every write but a root admin's bracket
 * write derives its event's locks in its own unit of work (`EventDerivations`, #3111). A bracket
 * write gives each new Game its lock in the insert (`gameLockOf`, #3376) and queues this job for
 * its slot locks and for Games it re-times (#2833). Its handler is
 * `LockTimeService.refreshEventLocks`; the dedupe key holds one job waiting per event.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RefreshEventLocksJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/**
 * A sport league's new lock profile (#3080): each event the change can move a lock of is worked
 * out again, one job per event, all collected into the writer's one insert. A job already waiting
 * for an event is joined, so a second delivery queues nothing new.
 */
export const refreshLockProfileLocksHandler: DomainEventHandler<typeof DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED> = {
  key: 'refresh-lock-profile-locks',
  queues: [BackgroundJobType.REFRESH_EVENT_LOCKS],
  jobs: (event, { queue }) => event.sportEventIds.map((sportEventId) => queue.request(BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:${sportEventId}`,
  })),
};

/** A bracket write's loaded games move its slots' locks; its re-timed or moved Games move their own. */
export const refreshBracketWrittenLocksHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_BRACKET_WRITTEN> = {
  key: 'refresh-bracket-written-locks',
  queues: [BackgroundJobType.REFRESH_EVENT_LOCKS],
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId: event.sportEventId }, {
    dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:${event.sportEventId}`,
  })],
};
