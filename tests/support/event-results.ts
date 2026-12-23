/**
 * The results step (#3113) for a unit test of a writer that holds it directly (settlement, the
 * pick voids, the slot tiebreakers, the player scores): the real `EventResults` over the test's
 * domain events, so the jobs of the result changes are collected as the app's would be, and a
 * `markResultsChanged` that records each set of events given a new results version. Given a
 * test's in-memory events (`InMemorySportEvents.sportEventRepo()`), it writes there too: their
 * results versions move and the jobs land in its background jobs.
 */
import type { SportEventRepository } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { DomainEvents } from '../../packages/core-api/src/modules/domain-events';
import { EventResults } from '../../packages/core-api/src/modules/events/event-derivations';
import { testDomainEvents } from './domain-events';

export interface TestEventResults extends EventResults {
  /** Each write's events, as the results step marked them, in the order written. */
  readonly marked: string[][];
  /** The jobs written with each of those writes. */
  readonly jobs: (readonly BackgroundJobRequest[])[];
}

export function testEventResults(
  domainEvents: Pick<DomainEvents, 'collectResults'> = testDomainEvents(),
  sportEvents?: Pick<SportEventRepository, 'markResultsChanged'>,
): TestEventResults {
  const marked: string[][] = [];
  const jobs: (readonly BackgroundJobRequest[])[] = [];
  const results = new EventResults({
    domainEvents,
    sportEvents: {
      markResultsChanged: async (ids, written) => {
        marked.push([...ids]);
        jobs.push(written);
        await sportEvents?.markResultsChanged(ids, written);
      },
    },
  });
  return Object.assign(results, { marked, jobs });
}
