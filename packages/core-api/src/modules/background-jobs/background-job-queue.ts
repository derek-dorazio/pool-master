/**
 * Queues background jobs (#1439). A job's payload is checked against its type's schema here, so a
 * bad payload fails where it was made, not minutes later on another task.
 *
 * A job whose cause is written elsewhere is queued in that write's transaction: the caller builds
 * the job with `request`, hands it to the adapter writing the cause, and calls `queued` once the
 * transaction has committed. Jobs with no other write go through `enqueueAll`.
 */

import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository, BackgroundJobRequeue } from '@poolmaster/shared/db';
import type { BackgroundJob, BackgroundJobRequest, BackgroundJobType, JobStart, ProviderCode } from '@poolmaster/shared/domain';
import { BACKGROUND_JOB_PAYLOADS, BACKGROUND_JOB_SCOPES, type BackgroundJobPayload } from './background-job-payloads';

/**
 * The jobs a write carries into its own transaction, and what to call once that write has
 * committed (the runner's wake). A write that fails or is not made leaves `queued` uncalled.
 */
export interface JobsForWrite {
  jobs: readonly BackgroundJobRequest[];
  queued(): void;
}

/** No jobs, and nothing to wake: what a write carries when nothing it changes needs one. */
export const NO_JOBS_FOR_WRITE: JobsForWrite = { jobs: [], queued: () => undefined };

/** Several writes' jobs carried by one write: all of them, and each one's wake once it commits. */
export function combineJobsForWrite(...writes: readonly JobsForWrite[]): JobsForWrite {
  return {
    jobs: writes.flatMap((write) => write.jobs),
    queued: () => { for (const write of writes) write.queued(); },
  };
}

export interface BackgroundJobOptions {
  /** Due at once when omitted. */
  runAt?: Date;
  /**
   * One job waiting for its first try per subject: a key such a job holds queues nothing, so a
   * request made twice (a double submit, a retried write, two sweeps) runs once. Every request
   * names its key (#3015). `null` says each request runs as a job of its own, for the rare job
   * whose payload differs per request and whose second run does no harm; the call says why.
   */
  dedupeKey: string | null;
  /**
   * The provider a sync job reads, by its Provider code (#2040), where its payload does not name
   * one (`BACKGROUND_JOB_SCOPES`). The queue keys the job to that Provider row.
   */
  providerCode?: ProviderCode;
}

export class InvalidBackgroundJobPayloadError extends Error {
  constructor(type: BackgroundJobType, detail: string) {
    super(`Invalid ${type} job payload: ${detail}`);
    this.name = 'InvalidBackgroundJobPayloadError';
  }
}

/**
 * Builds job requests and writes nothing (#3152): what a job builder, a domain event handler and
 * a job's handler hold. The request is written by whoever is handed it: the adapter writing its
 * cause, or the job runner for a job's own answer (`QueuesJobs`).
 */
export interface JobRequests {
  /** A job checked against its type's schema. */
  request<T extends BackgroundJobType>(type: T, payload: BackgroundJobPayload<T>, options: BackgroundJobOptions): BackgroundJobRequest;
}

/**
 * Wakes the runner once a write that carried jobs into its own transaction has committed (#3152):
 * held with `JobRequests` by what writes its jobs with its cause (the domain events, an import that
 * writes its rows and their jobs together). It writes nothing.
 */
export interface JobWake {
  /** A job the caller wrote in its own transaction has committed: run it now. */
  queued(): void;
}

/**
 * Writes job requests (#3152): held only by what starts work with no write behind it, which is a
 * sweep, an admin or webhook route that starts work on request, and the job runner. A service
 * raises a domain event instead, and a job answers `QueuesJobs`.
 */
export interface JobStarter {
  /** Queues one job built with `request`, wakes the runner, and answers the job. */
  enqueueRequestReturning(request: BackgroundJobRequest): Promise<BackgroundJob>;
  /** Queues jobs built with `request` in one write and wakes the runner; resolves to how many were written. */
  enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number>;
  /** A root admin's retry of a FAILED job (#2432): queued again, due now, and the runner woken. */
  requeueFailed(jobId: string): Promise<BackgroundJobRequeue>;
}

/** The one way to queue a background job; checks the payload against its type's schema first. */
export class BackgroundJobQueue implements JobRequests, JobStarter, JobWake {
  private runner?: { wake(): void };

  constructor(private readonly options: {
    jobs: Pick<BackgroundJobRepository, 'enqueueAll' | 'enqueueReturning' | 'requeueFailed'>;
    /** What started the work in progress: the entry point's scope (#1861, #3152). */
    currentStart: () => JobStart;
    now: Clock;
    /**
     * The Provider row of a code (#2040), read from the provider settings the task holds, so a sync
     * job is keyed to its Provider without a read; omitted, no job names a Provider.
     */
    providerIdOf?: (code: ProviderCode) => string | undefined;
  }) {}

  /**
   * The runner a queued job wakes, so a job on an idle system starts at once on the task that
   * queued it rather than at the next poll. Set once, when the app is built.
   */
  wakes(runner: { wake(): void }): void {
    this.runner = runner;
  }

  /** A job checked against its type's schema, for an adapter to write in the caller's transaction. */
  request<T extends BackgroundJobType>(
    type: T,
    payload: BackgroundJobPayload<T>,
    options: BackgroundJobOptions,
  ): BackgroundJobRequest {
    const parsed = BACKGROUND_JOB_PAYLOADS[type].safeParse(payload);
    if (!parsed.success) throw new InvalidBackgroundJobPayloadError(type, parsed.error.message);
    // The registries are exhaustive over the type, so the scope for `type` reads this payload.
    const scopeOf = BACKGROUND_JOB_SCOPES[type] as (payload: unknown) => ReturnType<(typeof BACKGROUND_JOB_SCOPES)[T]>;
    const { providerCode = options.providerCode, ...scope } = scopeOf(parsed.data);
    const providerId = providerCode === undefined ? undefined : this.options.providerIdOf?.(providerCode);
    return {
      type,
      payload: parsed.data,
      runAt: options.runAt,
      ...(options.dedupeKey !== null && { dedupeKey: options.dedupeKey }),
      // What started it (#1861, #3152) is the entry point's scope, never the caller's say: the
      // request, webhook delivery, sweep or job handler under way (`JobStarts.current`), which
      // throws when there is none.
      start: this.options.currentStart(),
      ...scope,
      ...(providerId !== undefined && { providerId }),
    };
  }

  /**
   * Queues one job built with `request`, wakes the runner, and answers the job (#1819): the one
   * written, or the job waiting for its first try that already holds its dedupe key.
   */
  async enqueueRequestReturning(request: BackgroundJobRequest): Promise<BackgroundJob> {
    const job = await this.options.jobs.enqueueReturning(request);
    this.queued();
    return job;
  }

  /** Queues jobs built with `request` in one write and wakes the runner; resolves to how many were written. */
  async enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number> {
    if (requests.length === 0) return 0;
    const written = await this.options.jobs.enqueueAll(requests);
    this.queued();
    return written;
  }

  /**
   * A root admin's retry of a FAILED job (#2432): queued again, due now, and the runner woken so
   * it runs at once rather than at the next poll. Wakes nothing when the job was not requeued.
   */
  async requeueFailed(jobId: string): Promise<BackgroundJobRequeue> {
    const requeue = await this.options.jobs.requeueFailed(jobId, this.options.now());
    if (requeue.outcome === 'REQUEUED') this.queued();
    return requeue;
  }

  /** A job the caller wrote in its own transaction has committed: run it now. */
  queued(): void {
    this.runner?.wake();
  }
}
