/**
 * The job that dates each Season slot of one event from its placed Games (#2689): its payload, the
 * request a write to the event's games makes, and the handler that collects it. Its handler is
 * `SeasonSlotDatesService.refreshFromGames`, which reads the slots and Games as they stand when the
 * job runs. The dedupe key holds one such job waiting per event, so a burst of game writes queues one.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RefreshSeasonSlotDatesJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/**
 * A load, a new kickoff or a move of an event's games can move its slots' dates, which are every
 * covering contest's cutoff: every such write carries the job that dates them again.
 */
export const refreshSeasonSlotDatesHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_GAMES_CHANGED> = {
  key: 'refresh-season-slot-dates',
  queues: [BackgroundJobType.REFRESH_SEASON_SLOT_DATES],
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.REFRESH_SEASON_SLOT_DATES, { sportEventId: event.sportEventId }, {
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_SLOT_DATES}:${event.sportEventId}`,
  })],
};
