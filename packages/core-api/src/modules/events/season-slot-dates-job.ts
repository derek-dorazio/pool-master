/**
 * The job that dates each Season slot of one event from its placed Games (#2689). Every write but
 * a root admin's bracket write derives its event's slot dates in its own unit of work
 * (`EventDerivations`, #3111); a bracket write queues this job. Its handler is
 * `SeasonSlotDatesService.refreshFromGames`; the dedupe key holds one job waiting per event.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RefreshSeasonSlotDatesJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/** A bracket write's loaded or timed games can move its slots' dates, every covering contest's cutoff. */
export const refreshBracketWrittenSlotDatesHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_BRACKET_WRITTEN> = {
  key: 'refresh-bracket-written-slot-dates',
  queues: [BackgroundJobType.REFRESH_SEASON_SLOT_DATES],
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.REFRESH_SEASON_SLOT_DATES, { sportEventId: event.sportEventId }, {
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_SLOT_DATES}:${event.sportEventId}`,
  })],
};
