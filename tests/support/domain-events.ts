/**
 * The app's domain event handler map (#1946) over test ports: a real `DomainEvents`, collecting
 * from the real `DOMAIN_EVENT_HANDLERS`, with a queue over the in-memory job table unless a test
 * passes its own, and nobody told of a postponed or moved event. A test about one of those follow-ups passes the port it watches.
 */

import { BackgroundJobQueue } from '../../packages/core-api/src/modules/background-jobs';
import { JobStartedAs } from '@poolmaster/shared/domain';
import { DomainEvents, type DomainEventHandlerContext, type DomainEventsDeps } from '../../packages/core-api/src/modules/domain-events';
import { inMemoryBackgroundJobs, testCurrentJobStart } from './in-memory-background-jobs';

/** A job queue over the in-memory job table, for a service that queues a job of its own. */
export function testJobQueue(): BackgroundJobQueue<typeof JobStartedAs.FOLLOW_UP> {
  return new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
}

/** Nobody told of a postponed or moved event. */
export const NOBODY_TOLD: DomainEventHandlerContext['sportEventChanged'] = { sportEventChangedJobs: async () => [], tiebreakerGamesChangedJobs: async () => [], lockMovedJobs: async () => [] };

export function testDomainEvents(deps: Partial<DomainEventsDeps> = {}): DomainEvents {
  return new DomainEvents({
    queue: deps.queue ?? new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart }),
    sportEventChanged: deps.sportEventChanged ?? NOBODY_TOLD,
  });
}
