/**
 * The job that runs the tiebreaker game rule for each slot of one event (#2048). Every write but a
 * root admin's bracket write derives its event's tiebreaker games in its own unit of work
 * (`EventDerivations`, #3111); a bracket write queues this job. Its handler is
 * `SlotTiebreakerService.refresh`; the dedupe key holds one job waiting per event.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RefreshSlotTiebreakersJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/** The job that runs the tiebreaker game rule again for one event's slots: one waiting per event. */
export function refreshSlotTiebreakersJob(queue: JobRequests, sportEventId: string): BackgroundJobRequest {
  return queue.request(BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, { sportEventId }, { dedupeKey: `${BackgroundJobType.REFRESH_SLOT_TIEBREAKERS}:${sportEventId}` });
}

/** A bracket write's loaded, timed or paired games can change which Game its slots' rule chooses. */
export const refreshBracketWrittenSlotTiebreakersHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_BRACKET_WRITTEN> = {
  key: 'refresh-bracket-written-slot-tiebreakers',
  queues: [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS],
  jobs: (event, { queue }) => [refreshSlotTiebreakersJob(queue, event.sportEventId)],
};

/**
 * A week's stored poll narrows its slots' tiebreaker games to the ranked ones (#2165): until it
 * arrived they waited, or were chosen from every game once the poll was overdue.
 */
export const refreshWeekPollSlotTiebreakersHandler: DomainEventHandler<typeof DomainEventType.WEEK_POLL_WRITTEN> = {
  key: 'refresh-week-poll-slot-tiebreakers',
  queues: [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS],
  jobs: (event, { queue }) => [refreshSlotTiebreakersJob(queue, event.sportEventId)],
};
