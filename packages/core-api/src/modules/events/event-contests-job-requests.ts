/**
 * The job that takes an event's contests live (#1952): when the event starts, and when a slot of it
 * starts (#2013). It is written with the status change, so a task that stops after the change still
 * moves them. The lifecycle sweep queues the same job on the clock, for every event under way that a
 * contest at its cutoff covers, as the backstop (#2913). Its handler is `EventLifecycleService.activateEventContests`, which reads the event again.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestStatus, SeasonSlotStatus, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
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
  type: typeof BackgroundJobType.ACTIVATE_EVENT_CONTESTS | typeof BackgroundJobType.REOPEN_EVENT_CONTESTS,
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

/** An event that starts takes its contests live at their cutoffs (#721), by this job written with the status. */
export const activateEventContestsHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> = {
  key: 'activate-event-contests',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  when: (event) => event.to === SportEventStatus.IN_PROGRESS,
  jobs: (event, { queue }) => [eventContestsJob(queue, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, event.sportEvent.id)],
};

/**
 * A slot that starts takes the contests covering it live (#2013): a contest's cutoff is its first
 * covered Game, so a contest on a later slot of an event already under way goes live when that slot
 * starts, not when the event did. The same job as the event's start, deduplicated with it.
 */
export const activateSlotContestsHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED> = {
  key: 'activate-slot-contests',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  when: (event) => event.from === SeasonSlotStatus.SCHEDULED,
  jobs: (event, { queue }) => [eventContestsJob(queue, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, event.sportEventId)],
};

/**
 * A game decided was played (#2914): an admin's or a provider's result, through the match result
 * write. A contest whose cutoff is that game's kickoff (a squares contest, #711) or its slot's
 * first game goes live, by the same job as a slot's start, deduplicated with it. A slot already
 * under way moves no status, so this is what takes a squares contest on a later game of it live.
 */
export const activateDecidedGameContestsHandler: DomainEventHandler<typeof DomainEventType.GAME_DECIDED> = {
  key: 'activate-decided-game-contests',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  jobs: (event, { queue }) => [eventContestsJob(queue, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, event.sportEventId)],
};

/** A scored period means the game is under way (#772, #2914): a squares contest on it goes live at its kickoff (#711). */
export const activatePeriodScoredContestsHandler: DomainEventHandler<typeof DomainEventType.GAME_PERIOD_SCORED> = {
  key: 'activate-period-scored-contests',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  jobs: (event, { queue }) => [eventContestsJob(queue, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, event.sportEventId)],
};

/**
 * Slots moved to a later start reopen the live contests whose cutoff moved back past now (#2015):
 * one job per event with a slot moved later, which reads the event and its contests as they then
 * stand. A slot dated for the first time or moved earlier reopens nothing.
 */
export const reopenRescheduledSlotContestsHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOTS_RESCHEDULED> = {
  key: 'reopen-rescheduled-slot-contests',
  queues: [BackgroundJobType.REOPEN_EVENT_CONTESTS],
  when: (event) => event.events.some((each) => each.movedLater),
  jobs: (event, { queue }) => event.events
    .filter((each) => each.movedLater)
    .map(({ sportEventId }) => eventContestsJob(queue, BackgroundJobType.REOPEN_EVENT_CONTESTS, sportEventId)),
};

/**
 * An event an admin moved to a later start reopens the same way (#2015): a contest on its own
 * timing (no covered slot, or a test slot) closes at the event's start. Its leagues' "Event moved"
 * email leaves out the contests the reopen tells instead (`reopeningContestIds`).
 */
export const reopenRescheduledEventContestsHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESCHEDULED> = {
  key: 'reopen-rescheduled-event-contests',
  queues: [BackgroundJobType.REOPEN_EVENT_CONTESTS],
  when: (event) => event.reopeningContestIds.size > 0,
  jobs: (event, { queue }) => [eventContestsJob(queue, BackgroundJobType.REOPEN_EVENT_CONTESTS, event.sportEvent.id)],
};

/**
 * A contest moved to OPEN, by its commissioner or by a reopen (#2927): its cutoff is now one the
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

/** Slots dated or moved (#2927): a contest's cutoff is its first covered Game, so the go-live job works out its time again. */
export const timeRescheduledSlotsGoLiveHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOTS_RESCHEDULED> = {
  key: 'time-rescheduled-slots-go-live',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  jobs: (event, { queue }) => goLiveTimeJobs(queue, event.events.map(({ sportEventId }) => sportEventId)),
};

/** An event moved (#2927): a contest on its own timing closes at the event's start, so the go-live job works out its time again. */
export const timeRescheduledEventGoLiveHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESCHEDULED> = {
  key: 'time-rescheduled-event-go-live',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  // Only an event still to finish has a cutoff ahead; a draft's contests cannot open yet.
  when: (event) => event.sportEvent.status === SportEventStatus.SCHEDULED || event.sportEvent.status === SportEventStatus.IN_PROGRESS,
  jobs: (event, { queue }) => goLiveTimeJobs(queue, [event.sportEvent.id]),
};

/** Games postponed or moved (#2927): a squares contest closes at its game's kickoff (#711), so the go-live job works out its time again. */
export const timeMovedGamesGoLiveHandler: DomainEventHandler<typeof DomainEventType.GAMES_POSTPONED_OR_MOVED> = {
  key: 'time-moved-games-go-live',
  queues: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS],
  jobs: (event, { queue }) => goLiveTimeJobs(queue, [event.sportEventId]),
};
