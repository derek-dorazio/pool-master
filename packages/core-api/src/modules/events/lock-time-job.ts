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

/** A bracket write's loaded games move its slots' locks; its re-timed or moved Games move their own. */
export const refreshBracketWrittenLocksHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_BRACKET_WRITTEN> = {
  key: 'refresh-bracket-written-locks',
  queues: [BackgroundJobType.REFRESH_EVENT_LOCKS],
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId: event.sportEventId }, {
    dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:${event.sportEventId}`,
  })],
};
