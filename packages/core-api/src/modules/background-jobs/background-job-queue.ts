/**
 * Queues background jobs (#1439). A job's payload is checked against its type's schema here, so a
 * bad payload fails where it was made, not minutes later on another task.
 *
 * A job whose cause is written elsewhere is queued in that write's transaction: the caller builds
 * the job with `request`, hands it to the adapter writing the cause, and calls `queued` once the
 * transaction has committed. A job with no other write uses `enqueue`.
 */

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
  /** One job waiting for its first try per subject: a key such a job holds queues nothing. */
  dedupeKey?: string;
  /**
   * The provider a sync job reads, by its Provider code (#2040), where its payload does not name
   * one (`BACKGROUND_JOB_SCOPES`). The queue keys the job to that Provider row.
   */
  providerCode?: ProviderCode;
  /**
   * What started it (#1861). Omitted, it is what the entry point in progress says: the queue's
   * `currentStart`, which in the app reads the request, sweep or job's handler under way
   * (`currentJobStart`) and throws when there is none.
   */
  start?: JobStart;
}

export class InvalidBackgroundJobPayloadError extends Error {
  constructor(type: BackgroundJobType, detail: string) {
    super(`Invalid ${type} job payload: ${detail}`);
    this.name = 'InvalidBackgroundJobPayloadError';
  }
}

/** The one way to queue a background job; checks the payload against its type's schema first. */
export class BackgroundJobQueue {
  private runner?: { wake(): void };

  constructor(private readonly options: {
    jobs: Pick<BackgroundJobRepository, 'enqueue' | 'enqueueAll' | 'enqueueReturning' | 'requeueFailed' | 'hasActiveJob'>;
    /** What started the work in progress, for a job queued without its own `start` (#1861). */
    currentStart: () => JobStart;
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
    options: BackgroundJobOptions = {},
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
      dedupeKey: options.dedupeKey,
      start: options.start ?? this.options.currentStart(),
      ...scope,
      ...(providerId !== undefined && { providerId }),
    };
  }

  /** Queues one job on its own and wakes the runner; resolves to whether it was written. */
  async enqueue<T extends BackgroundJobType>(
    type: T,
    payload: BackgroundJobPayload<T>,
    options: BackgroundJobOptions = {},
  ): Promise<boolean> {
    const written = await this.options.jobs.enqueue(this.request(type, payload, options));
    this.queued();
    return written;
  }

  /**
   * Queues one job on its own, wakes the runner, and answers the job (#1819): the one written, or
   * the job waiting for its first try that already holds its dedupe key.
   */
  async enqueueReturning<T extends BackgroundJobType>(
    type: T,
    payload: BackgroundJobPayload<T>,
    options: BackgroundJobOptions = {},
  ): Promise<BackgroundJob> {
    return this.enqueueRequestReturning(this.request(type, payload, options));
  }

  /** `enqueueReturning` for a job already built with `request`. */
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
  /** Whether a job of `type` about this event runs, or is queued due by `now` (#2927). */
  hasActiveJob(type: BackgroundJobType, sportEventId: string, now: Date): Promise<boolean> {
    return this.options.jobs.hasActiveJob({ type, sportEventId, now });
  }

  async requeueFailed(jobId: string): Promise<BackgroundJobRequeue> {
    const requeue = await this.options.jobs.requeueFailed(jobId, new Date());
    if (requeue.outcome === 'REQUEUED') this.queued();
    return requeue;
  }

  /** A job the caller wrote in its own transaction has committed: run it now. */
  queued(): void {
    this.runner?.wake();
  }
}
