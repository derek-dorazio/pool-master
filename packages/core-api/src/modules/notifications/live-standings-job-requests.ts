/**
 * The jobs that tell live contests their standings (#877, #2849), and the domain event handlers
 * that queue them. A write of an event's results (a round's scores, a settled event or week, a
 * decided game) queues SPORT_EVENT_LIVE_STANDINGS for the event; that job only fans out, queueing
 * one CONTEST_LIVE_STANDINGS per live contest on the event, so no job works across contests or
 * leagues. Their handlers are `LiveStandings.queueEventContests` and `LiveStandings.tellContest`, through `live-standings-job-handler.ts`.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const SportEventLiveStandingsJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
export type SportEventLiveStandingsJobPayload = z.infer<typeof SportEventLiveStandingsJobPayloadSchema>;

export const ContestLiveStandingsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type ContestLiveStandingsJobPayload = z.infer<typeof ContestLiveStandingsJobPayloadSchema>;

/**
 * The job for one event whose results were written. Its dedupe key holds one waiting per event, so
 * a burst of score writes queues one: it reads the event's contests when it runs.
 */
function sportEventLiveStandingsJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS}:${sportEventId}`,
  });
}

/**
 * The job for one live contest, due at `runAt`: a buffer after the write that made a moment, when
 * that moment is due. Its dedupe key holds one waiting per contest and minute, so a burst of writes
 * queues one, while a later write (another week settled in the same sitting, which holds the email
 * back to tell both) queues its own, due when that moment is.
 *
 * The minute is rounded up, never down: a moment made mid-minute is due a buffer after it, and a
 * job run before that finds nothing due and, with no sweep to look again, would never send (#2849).
 */
export function contestLiveStandingsJob(jobs: Pick<BackgroundJobQueue, 'request'>, contestId: string, runAt: Date): BackgroundJobRequest {
  const minute = new Date(Math.ceil(runAt.getTime() / 60_000) * 60_000);
  return jobs.request(BackgroundJobType.CONTEST_LIVE_STANDINGS, { contestId }, {
    runAt: minute,
    dedupeKey: `${BackgroundJobType.CONTEST_LIVE_STANDINGS}:${contestId}:${minute.toISOString()}`,
  });
}

/**
 * A write of an event's results can finish a round, or settle an event or week (settlement says
 * so for each event whose standings it froze), so it tells the event's live contests their
 * standings once due.
 */
export const tellLiveStandingsOnResultsChangedHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESULTS_CHANGED> = {
  key: 'tell-live-standings-for-changed-results',
  queues: [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS],
  jobs: (event, { queue }) => [sportEventLiveStandingsJob(queue, event.sportEventId)],
};

/** A decided game can finish a bracket round, so it tells the event's live contests their standings once due. */
export const tellLiveStandingsOnGameDecidedHandler: DomainEventHandler<typeof DomainEventType.GAME_DECIDED> = {
  key: 'tell-live-standings-for-decided-game',
  queues: [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS],
  jobs: (event, { queue }) => [sportEventLiveStandingsJob(queue, event.sportEventId)],
};
