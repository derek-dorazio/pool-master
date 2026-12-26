/**
 * The background job runner (#1439): claims due jobs and runs each with its type's handler. It
 * runs in every core-api task that runs the background work (all but `api`, #1186); the claim
 * skips rows another task holds, so two tasks never run one job. A queued job wakes it, and a
 * poll catches retries, lapsed leases and jobs queued on another task.
 *
 * A handler that throws is tried again 1, 5 and 30 minutes later, then the job is FAILED with an
 * error log. An error that asks for its job to run later, such as a provider rate limiting the
 * call (league model slice 1c), queues it again for then without counting the try. A task that stops mid-job leaves it RUNNING until its lease ends, and the next claim
 * after that runs it again, so every handler is idempotent. A job whose leases lapsed on every try is
 * given up FAILED, and when its type records sync runs, the runs it left unfinished fail with it (#1828).
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { BackgroundJobRepository, UnitOfWork } from '@poolmaster/shared/db';
import { BACKGROUND_JOB_RECORDS_SYNC_RUNS, JobErrorType, type BackgroundJob, type BackgroundJobType, type JobTrigger } from '@poolmaster/shared/domain';
import { errorMessageWithCause } from '../../core/error-message';
import type { JobStarts } from '../../core/job-start';
import { jobDeferredUntilOf, jobErrorTypeOf } from './job-error-type';
import { outsideRequest } from '../../core/request-scope';
import { afterCommit, namingUnitsOfWork, namingUnitsOfWorkPart } from '../../core/unit-of-work';
import { BACKGROUND_JOB_PAYLOADS, type BackgroundJobPayload } from './background-job-payloads';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type BackgroundJobAnswer, type BackgroundJobEnd } from './background-job-outcome';

/** How long after each failed try the next one is due: 1, 5 and 30 minutes, then FAILED. */
export const BACKGROUND_JOB_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;
export const BACKGROUND_JOB_MAX_ATTEMPTS = BACKGROUND_JOB_RETRY_DELAYS_MS.length + 1;
/** A claim holds a job this long; past it the job is due again on any task. */
export const BACKGROUND_JOB_LEASE_MS = 5 * 60_000;
/**
 * How often the runner looks for due jobs, unless the environment sets another. A queued job wakes
 * its own task's runner at once, so the poll only finds retries, lapsed leases and jobs another
 * task queued; ten seconds keeps an idle task's cost low (Derek 2026-11-08, #1446).
 */
export const BACKGROUND_JOB_POLL_MS = 10_000;
/** Jobs a task runs at once: few, so a burst of jobs never takes the pool that serves requests. */
export const BACKGROUND_JOB_CONCURRENCY = 2;
/** How long a stopping task waits for its jobs in flight; a lapsed lease re-runs the rest. */
const SHUTDOWN_GRACE_MS = 10_000;

/** What a handler is told about the job it runs. */
export interface BackgroundJobContext {
  jobId: string;
  /** 1 on the first try. */
  attempt: number;
  logger?: FastifyBaseLogger;
  /**
   * Holds this try's claim for another lease from now (#1819). A handler whose work can outlast
   * one lease calls it between steps; false means another task has claimed the job, and this try
   * should stop.
   */
  renewLease: () => Promise<boolean>;
  /**
   * What started this job (#1861), for what it records of its own start, such as its sync runs'
   * trigger. Jobs it queues in turn record SYSTEM.
   */
  trigger: JobTrigger;
}

export { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type BackgroundJobAnswer, type BackgroundJobEnd } from './background-job-outcome';

/**
 * One handler per job type, exhaustive, so a new type without a handler fails typecheck. A handler
 * answers what it did (#1861): how many rows it changed, whether it was held back, and anything to
 * keep as its result (#1819). The job keeps it with SUCCEEDED and Activity shows it, unless the
 * handler answers DISCARD_BACKGROUND_JOB: the try did nothing worth a row, and the job is deleted (#1865),
 * or RunAgainLater: what it waits on is not done yet, and the job runs again then (18.B). A run
 * that queues jobs (its own next run, or one per contest of its subject) answers them in
 * QueuesJobs and the runner writes them (#3152): no handler calls the queue.
 */
export type BackgroundJobHandlers = {
  [T in BackgroundJobType]: BackgroundJobHandler<BackgroundJobPayload<T>>;
};

/**
 * A job's handler. A function runs whole in the job's one unit of work, so it calls no provider. A
 * job that reads a provider is a `FetchThenWrite` (#3005): the runner runs `fetch` with no unit of
 * work open, then the write it answers in the job's unit of work, with the job's outcome. A job of
 * several independent parts is `InParts`: the runner runs each part in a unit of work of its own.
 * No handler opens a unit of work: the type says what the runner does.
 */
export type BackgroundJobHandler<Payload> =
  | ((payload: Payload, context: BackgroundJobContext) => Promise<BackgroundJobAnswer>)
  | FetchThenWrite<Payload>
  | InParts<Payload>;

/**
 * A job in two steps (#3005, `rules/architecture-rules.md` §5 *What shares a transaction*).
 *
 * `fetch` does everything that leaves the process and writes none of the job's rows: with no unit
 * of work open a write throws, so the split is held by structure. It reads our rows only to know
 * what to ask, and hands the write the provider's answer and ids, never our rows. The one thing it
 * may record is its sync run's marks (started, and failed when the provider fails), through the
 * run's owner (`FetchingJobRunMarks`): `fetch` code holds no unit of work.
 *
 * The write it answers runs in the job's unit of work, where a call that leaves the process
 * throws: every row it writes commits with the job's outcome or not at all. Anything can change
 * between the two steps, so the write reads again, under its own locks, every row it decides on.
 *
 * A `fetch` that fails leaves nothing written but the run's marks, and the retry fetches again.
 */
export interface FetchThenWrite<Payload> {
  fetch: (payload: Payload, context: BackgroundJobContext) => Promise<JobWrite>;
}

/** The second step of a `FetchThenWrite` job: writes what was fetched, in the job's unit of work. */
export type JobWrite = () => Promise<BackgroundJobAnswer>;

/**
 * A job of several independent parts (#3005): one Season of a league's events, one of the findings
 * checks. `parts` runs with no unit of work open and writes nothing: it answers the list of parts
 * and the closing write.
 *
 * The runner owns the loop. For each part in turn it runs the part's `fetch`, if it has one, with
 * no unit of work open, then the part's write in a unit of work of its own, and renews the job's
 * lease between parts. A part that fails is undone alone: the parts after it still run. Then the
 * closing write runs, told which parts failed. When none did, it commits with the job's outcome.
 * When any did, it commits alone, its answer is not kept, and the job fails with the first failed
 * part's error, so a retry runs every part again: a part's write is safe to run twice.
 */
export interface InParts<Payload> {
  parts: (payload: Payload, context: BackgroundJobContext) => Promise<JobParts>;
}

/** What an `InParts` job answers before any part runs. */
export interface JobParts {
  parts: readonly JobPart[];
  /** The closing write: what the job records of the whole (its sync run's outcome), and its answer. */
  close: (failed: readonly FailedJobPart[]) => Promise<BackgroundJobAnswer>;
}

/** One part: a write alone, for a part that asks no provider, or a fetch answering its write. */
export type JobPart =
  | { name: string; write: () => Promise<void>; fetch?: undefined }
  | { name: string; fetch: () => Promise<() => Promise<void>>; write?: undefined };

/** A part whose fetch or write threw, and what it threw. */
export interface FailedJobPart {
  name: string;
  error: unknown;
}

/**
 * A failure no retry can fix (#1819), such as a provider whose plan refuses the league: the job is
 * FAILED on this try rather than tried again later.
 */
export class PermanentBackgroundJobError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PermanentBackgroundJobError';
  }
}

export interface BackgroundJobRunnerOptions {
  jobs: Pick<BackgroundJobRepository, 'claimDue' | 'enqueueAll' | 'markSucceeded' | 'renewLease' | 'markRetry' | 'markDeferred' | 'markWaiting' | 'markFailed' | 'deleteClaimed'>;
  handlers: BackgroundJobHandlers;
  /**
   * The app's job start scope (#1861, #3152): each handler runs in it as SYSTEM, so a job it
   * queues records SYSTEM and not the start of the job that runs.
   */
  starts: Pick<JobStarts, 'runJobHandler'>;
  /**
   * Each job's handler and its outcome commit in one unit of work (#3005), and so does each of the
   * runner's own claims and marks.
   */
  unitOfWork: UnitOfWork;
  /**
   * Fails the sync runs a job left unfinished (#1828), for a job given up after its leases kept
   * lapsing whose type records sync runs (`BACKGROUND_JOB_RECORDS_SYNC_RUNS`); answers how many.
   */
  abandonedRuns?: { failRunsOfJob(job: BackgroundJob): Promise<number> };
  pollMs?: number;
  concurrency?: number;
  logger?: FastifyBaseLogger;
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The poll interval the environment variable BACKGROUND_JOB_POLL_MS sets, in milliseconds, else
 * ten seconds. Anything but a whole number above 0 refuses to start.
 */
export function readBackgroundJobPollMs(env: NodeJS.ProcessEnv): number {
  const raw = env['BACKGROUND_JOB_POLL_MS'];
  if (raw === undefined || raw === '') return BACKGROUND_JOB_POLL_MS;
  const pollMs = Number(raw);
  if (!Number.isInteger(pollMs) || pollMs <= 0) {
    throw new Error(`BACKGROUND_JOB_POLL_MS must be a whole number of milliseconds above 0; got "${raw}"`);
  }
  return pollMs;
}

/**
 * The most core-api tasks that run the background work at once (league model slice 1c), which the
 * environment variable BACKGROUND_JOB_MAX_TASKS sets; 1 when unset. Each task paces its provider
 * calls to an even share of a provider's rate limit, so this must be at least the most tasks a
 * deploy or scale-out runs together. Anything but a whole number above 0 refuses to start.
 */
export function readBackgroundJobMaxTasks(env: NodeJS.ProcessEnv): number {
  const raw = env['BACKGROUND_JOB_MAX_TASKS'];
  if (raw === undefined || raw === '') return 1;
  const maxTasks = Number(raw);
  if (!Number.isInteger(maxTasks) || maxTasks <= 0) {
    throw new Error(`BACKGROUND_JOB_MAX_TASKS must be a whole number above 0; got "${raw}"`);
  }
  return maxTasks;
}

/** Claims due background jobs and runs each with its type's handler; the only runner of jobs. */
export class BackgroundJobRunner {
  private timer?: ReturnType<typeof setInterval>;
  /** Resolves once nothing is running and the last claim found nothing more due. */
  private draining?: Promise<void>;
  private settleDrain?: () => void;
  /** The jobs this task is running, never more than the concurrency. */
  private readonly inFlight = new Set<Promise<void>>();
  private claiming = false;
  /** Counts asks to claim (wakes, polls, finished jobs), so a claim can tell one came meanwhile. */
  private claimAsks = 0;
  private stopping = false;
  private readonly now: Clock;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly concurrency: number;

  constructor(private readonly options: BackgroundJobRunnerOptions) {
    this.now = options.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); }));
    this.concurrency = options.concurrency ?? BACKGROUND_JOB_CONCURRENCY;
  }

  /**
   * Begins claiming due jobs on this server task, at once and then at every poll. Called at server
   * start; a second call does nothing.
   */
  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => { void this.drain(); }, this.options.pollMs ?? BACKGROUND_JOB_POLL_MS);
    this.timer.unref();
    void this.drain();
    this.options.logger?.info({ action: 'backgroundJobs.runner.start' }, 'Background job runner started');
  }

  /**
   * Stops claiming and waits a short grace period for the jobs in flight. A job still running
   * after it keeps its lease, and another task runs it again once the lease ends.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.draining) await Promise.race([this.draining, this.sleep(SHUTDOWN_GRACE_MS)]);
  }

  /** A job was queued: run it once the unit of work that queued it commits, rather than at the next poll. */
  wake(): void {
    afterCommit(() => { void this.drain(); });
  }

  /**
   * Runs every due job and resolves once none is left. Each slot claims its next job as soon as
   * its last one finishes (#1447), so one slow job never holds up the jobs behind it. A wake while
   * jobs run claims into any free slot at once. Never rejects: a failure is logged and the next
   * poll tries again.
   *
   * A drain a request wakes runs outside that request: it is shared by every later wake, and
   * neither the request's read memo nor its query budget is its own.
   */
  drain(): Promise<void> {
    if (this.stopping) return this.draining ?? Promise.resolve();
    this.draining ??= new Promise<void>((resolve) => { this.settleDrain = resolve; });
    const draining = this.draining;
    void outsideRequest(() => this.fill());
    return draining;
  }

  /** Claims due jobs into the free slots, then resolves the drain if nothing is left running. */
  private async fill(): Promise<void> {
    this.claimAsks++;
    if (this.claiming) return;
    this.claiming = true;
    try {
      let asksSeen: number;
      do {
        asksSeen = this.claimAsks;
        await this.claimIntoFreeSlots();
      } while (this.claimAsks !== asksSeen && !this.stopping);
    } catch (err) {
      this.options.logger?.error({
        action: 'backgroundJobs.runner.failure',
        data: { error: errorMessageWithCause(err) },
      }, 'Background job pass failed; the next poll tries again');
    } finally {
      this.claiming = false;
    }
    if (this.inFlight.size === 0) {
      const settle = this.settleDrain;
      this.draining = undefined;
      this.settleDrain = undefined;
      settle?.();
    }
  }

  /** Fills every free slot, until a claim comes back short of the slots it asked for. */
  private async claimIntoFreeSlots(): Promise<void> {
    while (!this.stopping) {
      const free = this.concurrency - this.inFlight.size;
      if (free <= 0) return;
      const now = this.now();
      // poolmaster-allow-query-in-loop: one claim per set of free slots, not per job
      const claimed = await this.options.unitOfWork.run(() => this.options.jobs.claimDue({
        now,
        limit: free,
        leaseUntil: new Date(now.getTime() + BACKGROUND_JOB_LEASE_MS),
      }));
      for (const job of claimed) this.runInSlot(job);
      if (claimed.length < free) return;
    }
  }

  /** Runs one job in a slot; when it ends, the slot claims the next due job. */
  private runInSlot(job: BackgroundJob): void {
    // Every unit of work the job opens is named by its type and scope, for the report of a slow one (#3739).
    const name = { entry: 'job' as const, name: job.type, ids: { jobId: job.id, sportLeagueId: job.sportLeagueId, sportEventId: job.sportEventId } };
    const running: Promise<void> = namingUnitsOfWork(name, () => this.runOne(job)).finally(() => {
      this.inFlight.delete(running);
      void this.fill();
    });
    this.inFlight.add(running);
  }

  private async runOne(job: BackgroundJob): Promise<void> {
    const refs = { jobId: job.id, type: job.type, attempt: job.attempts };
    try {
      if (job.attempts > BACKGROUND_JOB_MAX_ATTEMPTS) {
        // Only a lease that lapsed again and again gets here: each task running it stopped mid-run.
        if (!await this.options.unitOfWork.run(() => this.options.jobs.markFailed(job, { error: 'Gave up: every lease on this job lapsed', errorType: JobErrorType.TIMEOUT, completedAt: this.now() }))) {
          this.lostClaim(job);
          return;
        }
        const interruptedRunsFailed = await this.failAbandonedRuns(job);
        this.options.logger?.error({
          action: 'backgroundJobs.abandoned',
          data: { ...refs, ...(interruptedRunsFailed !== null && { interruptedRunsFailed }) },
        }, 'Gave up on a background job whose leases kept lapsing');
        return;
      }
      const parsed = BACKGROUND_JOB_PAYLOADS[job.type].safeParse(job.payload);
      if (!parsed.success) {
        // A payload that fails its schema fails every try alike, so it is not retried.
        const error = `Invalid payload: ${parsed.error.message}`;
        if (!await this.options.unitOfWork.run(() => this.options.jobs.markFailed(job, { error, errorType: JobErrorType.BAD_DATA, completedAt: this.now() }))) {
          this.lostClaim(job);
          return;
        }
        this.options.logger?.error({ action: 'backgroundJobs.invalidPayload', data: { ...refs, error } }, 'A background job\'s payload is invalid; it will not run');
        return;
      }
      const startedAt = this.now().getTime();
      // The registry is exhaustive over the type, so the handler for `job.type` reads this payload.
      const handler = this.options.handlers[job.type] as BackgroundJobHandler<unknown>;
      // A lease renewal commits at once, apart from the job's unit of work, so other tasks see it.
      const context: BackgroundJobContext = {
        jobId: job.id,
        attempt: job.attempts,
        logger: this.options.logger,
        renewLease: () => this.options.unitOfWork.runApart(() => this.options.jobs.renewLease(job, new Date(this.now().getTime() + BACKGROUND_JOB_LEASE_MS))),
        trigger: job.trigger,
      };
      // Jobs the handler queues were started by this one (#1861). A job that reads a provider
      // fetches first, with no unit of work open, and its write is the step that runs in the unit.
      const write: JobWrite = typeof handler === 'function'
        ? () => handler(parsed.data, context)
        : 'fetch' in handler
          ? await this.options.starts.runJobHandler(() => handler.fetch(parsed.data, context))
          : await this.runParts(await this.options.starts.runJobHandler(() => handler.parts(parsed.data, context)), context, refs);
      const run = () => this.options.starts.runJobHandler(write);
      // The jobs the answer queues and its outcome commit together: a try that lost its claim
      // queues none. The handler's writes share that unit of work (#3005), so a handler that throws
      // leaves nothing behind either.
      const record = async (answer: BackgroundJobAnswer): Promise<BackgroundJobEnd> => {
        const end = await this.recordOutcome(job, answer);
        if (end === null) throw new ClaimLostError();
        return end;
      };
      const outcome = await this.options.unitOfWork.run(async () => record(await run())).catch((err: unknown) => {
        if (err instanceof ClaimLostError) return null;
        throw err;
      });
      if (outcome === null) {
        this.lostClaim(job);
        return;
      }
      if (outcome === DISCARD_BACKGROUND_JOB) {
        this.options.logger?.info({
          action: 'backgroundJobs.discarded',
          data: { ...refs, durationMs: this.now().getTime() - startedAt },
        }, 'Background job succeeded with nothing to keep; its row was deleted');
        return;
      }
      if (outcome instanceof RunAgainLater) {
        this.options.logger?.info({
          action: 'backgroundJobs.waiting',
          data: { ...refs, runAgainAt: outcome.at.toISOString(), reason: outcome.reason },
        }, 'Background job is not done yet; it will run again then, and the try does not count');
        return;
      }
      this.options.logger?.info({
        action: 'backgroundJobs.succeeded',
        data: { ...refs, durationMs: this.now().getTime() - startedAt },
      }, 'Background job succeeded');
    } catch (err) {
      if (err instanceof ClaimLostError) {
        this.lostClaim(job);
        return;
      }
      await this.recordFailure(job, err);
    }
  }

  /**
   * Runs an `InParts` job's parts, each fetch with no unit of work open and each write in a unit of
   * its own, and answers the closing write for the job's unit of work. A failed part is logged and
   * the rest still run; with any failed, the closing write commits here, alone, and the first
   * failure is thrown, so the job fails as that error would fail it.
   */
  private async runParts(plan: JobParts, context: BackgroundJobContext, refs: Record<string, unknown>): Promise<JobWrite> {
    const { unitOfWork, starts } = this.options;
    const failed: FailedJobPart[] = [];
    for (const [index, part] of plan.parts.entries()) {
      // Another task holds the job now: it runs the parts, and this try stops.
      if (index > 0 && !await context.renewLease()) throw new ClaimLostError();
      try {
        const write = part.fetch === undefined ? part.write : await starts.runJobHandler(part.fetch);
        await namingUnitsOfWorkPart(part.name, () => unitOfWork.run(() => starts.runJobHandler(write)));
      } catch (error) {
        failed.push({ name: part.name, error });
        this.options.logger?.error({ action: 'backgroundJobs.partFailed', data: { ...refs, part: part.name }, err: error }, 'A part of a background job failed; its other parts still run');
      }
    }
    const [firstFailure] = failed;
    if (firstFailure === undefined) return () => plan.close(failed);
    await unitOfWork.run(() => starts.runJobHandler(() => plan.close(failed)));
    throw firstFailure.error;
  }

  /**
   * Writes a handler's answer: the jobs it queues, then how the try ends on its job (deleted when
   * it kept nothing, waiting when it is not done, succeeded otherwise). The caller's unit of work
   * holds both writes. Answers how the try ended, or null when this try no longer holds the claim:
   * the caller rolls back, so the jobs are not queued.
   */
  private async recordOutcome(job: BackgroundJob, answer: BackgroundJobAnswer): Promise<BackgroundJobEnd | null> {
    const end = answer instanceof QueuesJobs
      ? answer.end(answer.jobs.length === 0 ? 0 : await this.options.jobs.enqueueAll(answer.jobs))
      : answer;
    const held = end === DISCARD_BACKGROUND_JOB ? await this.options.jobs.deleteClaimed(job)
      : end instanceof RunAgainLater ? await this.options.jobs.markWaiting(job, { runAt: end.at })
        : await this.options.jobs.markSucceeded(job, this.now(), end);
    return held ? end : null;
  }

  /**
   * Fails the sync runs a given-up job left IN_PROGRESS (#1828), when its type records them; answers
   * how many, or null when its type records none or the write failed. The job is FAILED already, so
   * a failure here is logged, not thrown.
   */
  private async failAbandonedRuns(job: BackgroundJob): Promise<number | null> {
    const abandonedRuns = this.options.abandonedRuns;
    if (abandonedRuns === undefined || !BACKGROUND_JOB_RECORDS_SYNC_RUNS[job.type]) return null;
    try {
      return await this.options.unitOfWork.run(() => abandonedRuns.failRunsOfJob(job));
    } catch (err) {
      this.options.logger?.error({
        action: 'backgroundJobs.abandonedRunsFailed',
        data: { jobId: job.id, type: job.type, error: errorMessageWithCause(err) },
      }, 'Could not fail the sync runs of a background job given up on; they stay in progress');
      return null;
    }
  }

  /**
   * This try outran its lease and the job was claimed again: the newer attempt's outcome stands,
   * so this one's is not written.
   */
  private lostClaim(job: BackgroundJob): void {
    this.options.logger?.warn({
      action: 'backgroundJobs.claimLost',
      data: { jobId: job.id, type: job.type, attempt: job.attempts },
    }, 'A background job outran its lease and was claimed again; this try\'s outcome was not recorded');
  }

  private async recordFailure(job: BackgroundJob, err: unknown): Promise<void> {
    const error = errorMessageWithCause(err);
    const errorType = jobErrorTypeOf(err);
    const refs = { jobId: job.id, type: job.type, attempt: job.attempts, error, errorType };
    try {
      const deferUntil = err instanceof PermanentBackgroundJobError ? null : jobDeferredUntilOf(err);
      if (deferUntil !== null) {
        if (!await this.options.unitOfWork.run(() => this.options.jobs.markDeferred(job, { runAt: deferUntil, error, errorType }))) {
          this.lostClaim(job);
          return;
        }
        this.options.logger?.warn({
          action: 'backgroundJobs.deferred',
          data: { ...refs, deferUntil: deferUntil.toISOString() },
        }, 'Background job was turned away for now; it will run again then, and the try does not count');
        return;
      }
      // The delay before the next try, none once every retry is spent.
      const retryInMs = BACKGROUND_JOB_RETRY_DELAYS_MS[job.attempts - 1];
      if (retryInMs !== undefined && !(err instanceof PermanentBackgroundJobError)) {
        if (!await this.options.unitOfWork.run(() => this.options.jobs.markRetry(job, { runAt: new Date(this.now().getTime() + retryInMs), error, errorType }))) {
          this.lostClaim(job);
          return;
        }
        this.options.logger?.warn({ action: 'backgroundJobs.retry', data: { ...refs, retryInMs } }, 'Background job failed; it will be tried again');
        return;
      }
      if (!await this.options.unitOfWork.run(() => this.options.jobs.markFailed(job, { error, errorType, completedAt: this.now() }))) {
        this.lostClaim(job);
        return;
      }
      this.options.logger?.error({ action: 'backgroundJobs.failed', data: refs }, 'Background job failed on its last try; it will not run again');
    } catch (recordErr) {
      // The lease lapses and the job is tried again.
      this.options.logger?.error({
        action: 'backgroundJobs.recordFailure',
        data: { ...refs, recordError: errorMessageWithCause(recordErr) },
      }, 'Could not record a background job failure');
    }
  }
}

/** Thrown inside a job's unit of work when its try lost the claim, so the handler's writes roll back. */
class ClaimLostError extends Error {
  constructor() {
    super('This try of the job lost its claim');
    this.name = 'ClaimLostError';
  }
}
