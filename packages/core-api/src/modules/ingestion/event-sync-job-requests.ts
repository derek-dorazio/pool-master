/**
 * The event sync jobs' requests (#2009): what a SYNC_EVENT_FIELD or SYNC_EVENT_SCORES job carries,
 * and the one builder of either for a write. Kept apart from the jobs that run them, so the job
 * payload registry can read the schema without the runner's imports.
 */

import { z } from 'zod';
import {
  BackgroundJobType,
  ProviderSyncKind,
  syncsOnSchedule,
  type BackgroundJob,
  type BackgroundJobRequest,
} from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { DomainEventType } from '../domain-events/domain-event';
import type { EventSyncKind } from './core/sync-orchestrator';

/** Which run an event sync job records (#3014). */
export const EventSyncOf = {
  /** The SUBMITTED run a root admin's Sync now wrote for it (#1441): the job runs that run. */
  SUBMITTED_RUN: 'SUBMITTED_RUN',
  /** A run of its own, recorded by its trigger: the schedule's, a webhook's, or a rating week's sync. */
  OWN_RUN: 'OWN_RUN',
} as const;
export type EventSyncOf = (typeof EventSyncOf)[keyof typeof EventSyncOf];

/** An event sync job's payload: the event, and for a Sync now the run its admin submitted. */
export const EventSyncJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(EventSyncOf.SUBMITTED_RUN), sportEventId: z.uuid(), syncRunId: z.uuid() }),
  z.object({ of: z.literal(EventSyncOf.OWN_RUN), sportEventId: z.uuid() }),
]);
export type EventSyncJobPayload = z.infer<typeof EventSyncJobPayloadSchema>;

/** Each event sync kind's job type. */
export const EVENT_SYNC_JOB_TYPES = {
  [ProviderSyncKind.FIELD]: BackgroundJobType.SYNC_EVENT_FIELD,
  [ProviderSyncKind.SCORES]: BackgroundJobType.SYNC_EVENT_SCORES,
} as const satisfies Record<EventSyncKind, BackgroundJobType>;

/**
 * The SUBMITTED run a Sync now's job names in its payload (#1828), which carries the job's id only
 * once a try starts it: a job given up before any try did still owns it. None for another job.
 */
export function submittedSyncRunIdsOf(job: Pick<BackgroundJob, 'type' | 'payload'>): string[] {
  if (!(Object.values(EVENT_SYNC_JOB_TYPES) as BackgroundJob['type'][]).includes(job.type)) return [];
  const parsed = EventSyncJobPayloadSchema.safeParse(job.payload);
  return parsed.success && parsed.data.of === EventSyncOf.SUBMITTED_RUN ? [parsed.data.syncRunId] : [];
}

/**
 * Which waiting job of an event's kind a request joins: one queued on the schedule or a webhook's
 * coalesced sync (SYNC), or a webhook's reconciling sync after a game ends (RECONCILE, #1499),
 * which waits apart so the coalesced one never swallows it.
 */
export const EventSyncWait = {
  SYNC: 'SYNC',
  RECONCILE: 'RECONCILE',
} as const;
export type EventSyncWait = (typeof EventSyncWait)[keyof typeof EventSyncWait];

/**
 * One event sync job, built for a write. A Sync now's job is keyed by the run its admin submitted,
 * so it is queued once however often it is asked for; any other holds one waiting job per event,
 * kind and wait, keyed by our own ids.
 */
export function eventSyncJob(
  jobs: JobRequests,
  kind: EventSyncKind,
  payload: EventSyncJobPayload,
  options: { runAt?: Date; wait?: EventSyncWait },
): BackgroundJobRequest {
  const type = EVENT_SYNC_JOB_TYPES[kind];
  return jobs.request(type, payload, {
    ...(options.runAt !== undefined && { runAt: options.runAt }),
    dedupeKey: payload.of === EventSyncOf.SUBMITTED_RUN
      ? `${type}:${payload.of}:${payload.syncRunId}`
      : `${type}:${options.wait ?? EventSyncWait.SYNC}:${payload.sportEventId}`,
  });
}

/**
 * Games a feed placed after their scores window (#3278) have their scores read at once: one scores
 * sync of the event, which joins a waiting one (`eventSyncJob`'s dedupe key). The sync tick polls
 * only Games whose kickoff is within the window, so without it such a Game waits for the next
 * events sync. Only for a provider the clock starts: one that starts on load reads its scores when
 * its document is loaded (#3393).
 */
export const syncScoresOfLatePlacedGamesHandler: DomainEventHandler<typeof DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW> = {
  key: 'sync-scores-of-late-placed-games',
  queues: [BackgroundJobType.SYNC_EVENT_SCORES],
  when: (event) => syncsOnSchedule(event.scoresSyncStart),
  jobs: (event, { queue }) => [eventSyncJob(queue, ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.sportEventId }, {})],
};

/**
 * A results write that leaves a match the field sync can now place (#3724, #3734) has the event's
 * field read again: one field sync of the event, which joins a waiting one. It places a reseeded
 * round from the provider's games when they pair the teams as the reseed does
 * (`placeReseededRounds`), and links a match whose sides are now both set to the provider's game
 * between those two teams. For every provider, one that starts on load too: its sync reads the
 * document last loaded, so a FIELD loaded before the result is placed without being loaded again.
 */
export const syncFieldOfPlaceableMatchesHandler: DomainEventHandler<typeof DomainEventType.MATCHES_PLACEABLE> = {
  key: 'sync-field-of-placeable-matches',
  queues: [BackgroundJobType.SYNC_EVENT_FIELD],
  jobs: (event, { queue }) => [eventSyncJob(queue, ProviderSyncKind.FIELD, { of: EventSyncOf.OWN_RUN, sportEventId: event.sportEventId }, {})],
};
