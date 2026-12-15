/**
 * The jobs that catch an event's statuses up with its Matches where no writer derived them (#2013,
 * #1953): an event switched back to its automatic lifecycle, and one released from draft. Each job
 * runs the event's derivations (`EventDerivations`, #3111), which every result writer now runs in
 * its own unit of work; #3117 has these two writers derive in theirs too, and the jobs go. The
 * dedupe key holds one job waiting per event.
 */

import { z } from 'zod';
import { BackgroundJobType, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RefreshStatusJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

function refreshJob(
  jobs: JobRequests,
  type: typeof BackgroundJobType.REFRESH_SLOT_STATUS | typeof BackgroundJobType.REFRESH_EVENT_STATUS,
  sportEventId: string,
): BackgroundJobRequest {
  return jobs.request(type, { sportEventId }, { dedupeKey: `${type}:${sportEventId}` });
}

/**
 * An event switched back to its automatic lifecycle catches up with its Matches: its slots, held
 * while it was off, are refreshed, and so is its status.
 */
export const catchUpEventStatusHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON> = {
  key: 'catch-up-event-status',
  queues: [BackgroundJobType.REFRESH_SLOT_STATUS, BackgroundJobType.REFRESH_EVENT_STATUS],
  jobs: (event, { queue }) => [
    refreshJob(queue, BackgroundJobType.REFRESH_SLOT_STATUS, event.sportEventId),
    refreshJob(queue, BackgroundJobType.REFRESH_EVENT_STATUS, event.sportEventId),
  ],
};

/**
 * A released event takes up where its slots stand: a draft does not follow them, so results
 * loaded or played before its release left it behind. Its status is refreshed.
 */
export const releasedEventStatusHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> = {
  key: 'refresh-released-event-status',
  queues: [BackgroundJobType.REFRESH_EVENT_STATUS],
  when: (event) => event.from === SportEventStatus.DRAFT,
  jobs: (event, { queue }) => [refreshJob(queue, BackgroundJobType.REFRESH_EVENT_STATUS, event.sportEvent.id)],
};
