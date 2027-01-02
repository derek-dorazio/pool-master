/**
 * The handler of the job that brings one event's worked-out facts up to date (#4550); what queues
 * it and why is in `event-derivations-job-requests.ts`.
 */

import type { BackgroundJobOutcome } from '@poolmaster/shared/domain';
import { EventWrite, type EventDerivations } from './event-derivations';
import type { RefreshEventDerivationsJobPayload } from './event-derivations-job-requests';

/** The job's handler, in the job's unit of work: the event's facts as a write of its games leaves them. */
export function refreshEventDerivationsJobHandler(derivations: Pick<EventDerivations, 'afterWrite'>): (payload: RefreshEventDerivationsJobPayload) => Promise<BackgroundJobOutcome> {
  return ({ sportEventId }) => derivations.afterWrite([sportEventId], [EventWrite.GAMES_CHANGED]);
}
