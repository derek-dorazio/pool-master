/**
 * The event sync jobs' requests (#2009): what a SYNC_EVENT_FIELD or SYNC_EVENT_SCORES job carries,
 * and the one builder of either for a write. Kept apart from the jobs that run them, so the job
 * payload registry can read the schema without the runner's imports.
 */

import { z } from 'zod';
import {
  BackgroundJobType,
  ProviderSyncKind,
  type BackgroundJob,
  type BackgroundJobRequest,
  type JobStart,
  type ProviderCode,
} from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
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
  jobs: Pick<BackgroundJobQueue, 'request'>,
  kind: EventSyncKind,
  payload: EventSyncJobPayload,
  options: { start: JobStart; providerCode: ProviderCode; runAt?: Date; wait?: EventSyncWait },
): BackgroundJobRequest {
  const type = EVENT_SYNC_JOB_TYPES[kind];
  return jobs.request(type, payload, {
    start: options.start,
    providerCode: options.providerCode,
    ...(options.runAt !== undefined && { runAt: options.runAt }),
    dedupeKey: payload.of === EventSyncOf.SUBMITTED_RUN
      ? `${type}:${payload.of}:${payload.syncRunId}`
      : `${type}:${options.wait ?? EventSyncWait.SYNC}:${payload.sportEventId}`,
  });
}
