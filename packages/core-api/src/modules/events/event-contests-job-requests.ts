/**
 * The job that takes an event's contests live (#1952) at their locks (#3078): it runs when a lock
 * is set or moves, works out the next lock, and queues itself for it (#2927). The lifecycle sweep
 * queues the same job on the clock, for every event with a contest at its lock, as the backstop (#2913). Its handler is `EventLifecycleService.activateEventContests`, which reads the event again.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestStatus, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const EventContestsJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
export type EventContestsJobPayload = z.infer<typeof EventContestsJobPayloadSchema>;

/** A contest goes live from OPEN; any other status is left where it is. */
export const CONTEST_STATUSES_STARTABLE: readonly ContestStatus[] = [ContestStatus.OPEN];
/**
 * The contests the go-live job reads at a cutoff: those that go live, and drafts that may never
 * open (#2015). The lifecycle sweep queues the job only for an event one of these covers (#2913).
 */
export const CONTEST_STATUSES_AT_CUTOFF: readonly ContestStatus[] = [...CONTEST_STATUSES_STARTABLE, ContestStatus.DRAFT];

/**
 * One job per event waiting for its first try: a second start of the event before it runs queues
 * nothing more, and the waiting job reads the event as it then stands.
 */
function eventContestsJob(
  jobs: Pick<BackgroundJobQueue, 'request'>,
  type: typeof BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
  sportEventId: string,
): BackgroundJobRequest {
  return jobs.request(type, { sportEventId }, { dedupeKey: `${type}:${sportEventId}` });
}

/**
 * The go-live job for one event (#1952), deduplicated with every other request for it: what the
 * lifecycle sweep queues for each event with a contest at its cutoff (#2913). With `runAt`, the
 * job waiting for a contest's cutoff (#2927): one per event and time, its key naming the time, so
 * a job waiting for a later cutoff never holds back one asked for now or for an earlier cutoff.
 */
export function activateEventContestsJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string, runAt?: Date): BackgroundJobRequest {
  if (runAt === undefined) return eventContestsJob(jobs, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, sportEventId);
  return jobs.request(BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId }, {
    runAt,
    dedupeKey: `${BackgroundJobType.ACTIVATE_EVENT_CONTESTS}:${sportEventId}:${runAt.toISOString()}`,
  });
}

/** The go-live job, to run now, for an event a cutoff was set or moved on: it works out when to run next (#2927). */
function goLiveTimeJobs(queue: Pick<BackgroundJobQueue, 'request'>, sportEventIds: readonly string[]): BackgroundJobRequest[] {
  return [...new Set(sportEventIds)].map((sportEventId) => activateEventContestsJob(queue, sportEventId));
}

/**
 * A contest moved to OPEN by its commissioner (#2927): its cutoff is now one the
 * go-live job must wait for, so the job runs now on the event that cutoff is on (`sportEventId`),
 * works out the time, and queues itself for it.
 */
export const timeOpenedContestGoLiveHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'time-opened-contest-go-live',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  when: (event) => event.to === ContestStatus.OPEN && event.sportEventId !== undefined,
  // `when` holds the event; the filter only narrows its type.
  jobs: (event, { queue }) => goLiveTimeJobs(queue, [event.sportEventId].filter((sportEventId): sportEventId is string => sportEventId !== undefined)),
};

/**
 * Locks set or moved (#3078): a contest goes live at its lock, so the go-live job works out its
 * time again. The lock-time job says so in the write that moves them; a feed's status, a slot's
 * start or a scored period takes no contest live.
 */
export const timeMovedLocksGoLiveHandler: DomainEventHandler<typeof DomainEventType.CONTEST_LOCKS_MOVED> = {
  key: 'time-moved-locks-go-live',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  jobs: (event, { queue }) => goLiveTimeJobs(queue, [event.sportEventId]),
};

/** An event moved (#2927): a contest on its own timing closes at the event's start, so the go-live job works out its time again. */
export const timeRescheduledEventGoLiveHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESCHEDULED> = {
  key: 'time-rescheduled-event-go-live',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  // Only an event still to finish has a cutoff ahead; a draft's contests cannot open yet.
  when: (event) => event.sportEvent.status === SportEventStatus.SCHEDULED || event.sportEvent.status === SportEventStatus.IN_PROGRESS,
  jobs: (event, { queue }) => goLiveTimeJobs(queue, [event.sportEvent.id]),
};

