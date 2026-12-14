/**
 * The job that tells members the start a synced event settled on after a move they were not told
 * of (#1735, #3150): its payload, and the handler that collects it from the league events sync's
 * SPORT_EVENT_START_SETTLED. Its runner is `SportEventService.tellSettledStart`, which reads the
 * event and the start members were last told as they stand when the job runs, so each event is
 * told in a job of its own however many settle in one run. The dedupe key holds one such job
 * waiting per event, so runs close together queue one.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const TellSettledEventStartJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/** An event whose held-back start the feed left where it was is told it in its own job. */
export const tellSettledEventStartHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_START_SETTLED> = {
  key: 'tell-settled-event-start',
  queues: [BackgroundJobType.TELL_SETTLED_EVENT_START],
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.TELL_SETTLED_EVENT_START, { sportEventId: event.sportEventId }, {
    dedupeKey: `${BackgroundJobType.TELL_SETTLED_EVENT_START}:${event.sportEventId}`,
  })],
};
