/**
 * The background job runner (#1439): claims due jobs and runs each with its type's handler. It
 * runs in every core-api task that runs the background work (all but `api`, #1186); the claim
 * skips rows another task holds, so two tasks never run one job. A queued job wakes it, and a
 * poll catches retries, lapsed leases and jobs queued on another task.
 *
 * A handler that throws failed its run. What runs a failed job again is a fact of its type
 * (`BackgroundJobTypeDefinition.rerunBy`, #4476): the runner tries it again after each wait of the
 * system config's `rerun` only for follow-up work queued once (QUEUE), then the job is FAILED with
 * an error log; work a schedule or a person starts is FAILED on the first failed try, and the next
 * scheduled run or the person runs it again.
 *
 * A handler of a job type with items never throws for one item: it answers the failed ones as item
 * errors, and the runner ends the job by the one rule (`endOfItems`): SUCCEEDED, COMPLETED_WITH_ITEM_ERRORS
 * (nothing runs it again by itself), or FAILED when not one item was done. An error that asks for its job to run later, such as a provider rate limiting the
 * call (league model slice 1c), queues it again for then without counting the try. A task that stops mid-job leaves it RUNNING until its lease ends, and the next claim
 * after that runs it again, so every handler is idempotent. A job whose leases lapsed on every try is
 * given up FAILED, and when its type records sync runs, the runs it left unfinished fail with it (#1828).
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { BackgroundJobRepository, BackgroundJobTypeDefinitionReader, UnitOfWork } from '@poolmaster/shared/db';
import {
  BackgroundJobItemKind,
  BackgroundJobRerunBy,
  ItemsEnd,
  JobErrorType,
  endOfItems,
  errorTypeOfNoItemDone,
  keptItemErrors,
  whoRerunsFailedJob,
  type BackgroundJob,
  type BackgroundJobItemsAnswer,
  type BackgroundJobOutcome,
  type BackgroundJobOutcomeWithItems,
  type BackgroundJobType,
  type BackgroundJobTypeCommittingMoreThanOnce,
  type BackgroundJobTypeWithItems,
  type ItemCounts,
  type JobTrigger,
} from '@poolmaster/shared/domain';
import { errorMessageWithCause } from '../../core/error-message';
import type { JobStarts } from '../../core/job-start';
import { jobDeferredUntilOf, jobErrorTypeOf } from './job-error-type';
import { outsideRequest } from '../../core/request-scope';
import { afterCommit, namingUnitsOfWork, namingUnitsOfWorkPart } from '../../core/unit-of-work';
import { BACKGROUND_JOB_PAYLOADS, type BackgroundJobPayload } from './background-job-payloads';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type AnyBackgroundJobOutcome, type BackgroundJobAnswer, type BackgroundJobEnd } from './background-job-outcome';

/** The runner's part of the system config, which the composition root hands it (`backgroundJobRunnerTuning`). */
export interface BackgroundJobRunnerTuning {
  /** The wait after each failed try before the next; once they are spent, the job is FAILED. */
  readonly retryDelaysMs: readonly number[];
  /** How often the runner looks for due jobs. A queued job wakes its own task's runner at once. */
  readonly pollMs: number;
  /** A claim holds a job this long; past it the job is due again on any task. */
  readonly leaseMs: number;
  /** Jobs this task runs at once. */
  readonly concurrency: number;
  /** How long a stopping task waits for its jobs in flight; a lapsed lease re-runs the rest. */
  readonly shutdownGraceMs: number;
}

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

export { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type AnyBackgroundJobOutcome, type BackgroundJobAnswer, type BackgroundJobEnd } from './background-job-outcome';

/**
 * One handler per job type, exhaustive, so a new type without a handler fails typecheck. A handler
 * answers what it did (#1861): how many rows it changed, whether it was held back, and anything to
 * keep as its result (#1819). The job keeps it with SUCCEEDED and Activity shows it, unless the
 * handler answers DISCARD_BACKGROUND_JOB: the try did nothing worth a row, and the job is deleted (#1865),
 * or RunAgainLater: what it waits on is not done yet, and the job runs again then (18.B). A run
 * that queues jobs (its own next run, or one per contest of its subject) answers them in
 * QueuesJobs and the runner writes them (#3152): no handler calls the queue.
 *
 * What a type's handler may be and may answer is read off its definition (#4476): only a type with
 * items answers item errors (`BackgroundJobOutcomeOf`), and a type is `InParts` exactly when its
 * definition says one try commits more than once, so neither fact can be stated one way and built
 * the other.
 */
export type BackgroundJobHandlers = {
  [T in BackgroundJobType]: T extends BackgroundJobTypeCommittingMoreThanOnce
    ? InParts<BackgroundJobPayload<T>, BackgroundJobOutcomeOf<T>>
    : OneCommitJobHandler<BackgroundJobPayload<T>, BackgroundJobOutcomeOf<T>>;
};

/** What a handler of the job type reports of a finished try: item errors only for a type whose definition names items. */
export type BackgroundJobOutcomeOf<T extends BackgroundJobType> = T extends BackgroundJobTypeWithItems ? BackgroundJobOutcomeWithItems : BackgroundJobOutcome;

/**
 * A job's handler. A function runs whole in the job's one unit of work, so it calls no provider. A
 * job that reads a provider is a `FetchThenWrite` (#3005): the runner runs `fetch` with no unit of
 * work open, then the write it answers in the job's unit of work, with the job's outcome. A job of
 * several independent parts is `InParts`: the runner runs each part in a unit of work of its own.
 * No handler opens a unit of work: the type says what the runner does.
 */
export type BackgroundJobHandler<Payload, Outcome extends AnyBackgroundJobOutcome = BackgroundJobOutcome> =
  | OneCommitJobHandler<Payload, Outcome>
  | InParts<Payload, Outcome>;

/** A handler whose try commits once: its writes, the jobs it queues and its outcome, in the job's one unit of work. */
export type OneCommitJobHandler<Payload, Outcome extends AnyBackgroundJobOutcome = BackgroundJobOutcome> =
  | ((payload: Payload, context: BackgroundJobContext) => Promise<BackgroundJobAnswer<Outcome>>)
  | FetchThenWrite<Payload, Outcome>;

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
export interface FetchThenWrite<Payload, Outcome extends AnyBackgroundJobOutcome = BackgroundJobOutcome> {
  fetch: (payload: Payload, context: BackgroundJobContext) => Promise<JobWrite<Outcome>>;
}

/** The second step of a `FetchThenWrite` job: writes what was fetched, in the job's unit of work. */
export type JobWrite<Outcome extends AnyBackgroundJobOutcome = BackgroundJobOutcome> = () => Promise<BackgroundJobAnswer<Outcome>>;

/**
 * A job of several independent parts (#3005): one Season of a league's events, one of the findings
 * checks. `parts` runs with no unit of work open and writes nothing: it answers the list of parts
 * and the closing write.
 *
 * The runner owns the loop. For each part in turn it runs the part's `fetch`, if it has one, with
 * no unit of work open, then the part's write in a unit of work of its own, and renews the job's
 * lease between parts. A part that fails is undone alone: the parts after it still run. Then the
 * closing write runs, told which parts failed, and commits with the job's outcome.
 *
 * The runner never throws a part's error (#4476). The close says how the job ended: with parts
 * failed it answers them as item errors (`BackgroundJobOutcomeWithItems.itemErrors`: how many items
 * were done, and each that was not), and the job ends COMPLETED_WITH_ITEM_ERRORS, or FAILED when not
 * one item was done. A close that throws fails the job, and nothing it wrote is kept. A try can
 * stop with some parts saved, so a part's write is safe to run twice, and the type's
 * `[stopped-halfway]` test proves it.
 */
export interface InParts<Payload, Outcome extends AnyBackgroundJobOutcome = BackgroundJobOutcome> {
  parts: (payload: Payload, context: BackgroundJobContext) => Promise<JobParts<Outcome>>;
}

/** What an `InParts` job answers before any part runs. */
export interface JobParts<Outcome extends AnyBackgroundJobOutcome = BackgroundJobOutcome> {
  parts: readonly JobPart[];
  /** The closing write: what the job records of the whole (its sync run's outcome), and its answer. */
  close: (failed: readonly FailedJobPart[]) => Promise<BackgroundJobAnswer<Outcome>>;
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
  jobs: Pick<BackgroundJobRepository, 'claimDue' | 'enqueueAll' | 'markSucceeded' | 'markCompletedWithItemErrors' | 'renewLease' | 'markRetry' | 'markDeferred' | 'markWaiting' | 'markFailed' | 'deleteClaimed'>;
  handlers: BackgroundJobHandlers;
  /** What each job type is (#4422): whether its tries are sync runs, and who runs a failed job of it again (#4476). */
  backgroundJobTypeDefinitions: Pick<BackgroundJobTypeDefinitionReader, 'definitionOf'>;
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
   * lapsing whose type records sync runs (`BackgroundJobTypeDefinition.recordsSyncRuns`); answers how many.
   */
  abandonedRuns?: { failRunsOfJob(job: BackgroundJob): Promise<number> };
  tuning: BackgroundJobRunnerTuning;
  logger?: FastifyBaseLogger;
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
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

  constructor(private readonly options: BackgroundJobRunnerOptions) {
    this.now = options.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); }));
  }

  /**
   * Begins claiming due jobs on this server task, at once and then at every poll. Called at server
   * start; a second call does nothing.
   */
  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => { void this.drain(); }, this.options.tuning.pollMs);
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
    if (this.draining) await Promise.race([this.draining, this.sleep(this.options.tuning.shutdownGraceMs)]);
    // `draining` is cleared once nothing runs, so one still set here was cut off by the grace.
    this.options.logger?.info({ action: 'backgroundJobs.runner.stop', jobsLeftRunning: this.draining !== undefined }, 'Background job runner stopped');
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
      const free = this.options.tuning.concurrency - this.inFlight.size;
      if (free <= 0) return;
      const now = this.now();
      // poolmaster-allow-query-in-loop: one claim per set of free slots, not per job
      const claimed = await this.options.unitOfWork.run(() => this.options.jobs.claimDue({
        now,
        limit: free,
        leaseUntil: new Date(now.getTime() + this.options.tuning.leaseMs),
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
      if (job.attempts > this.options.tuning.retryDelaysMs.length + 1) {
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
      const handler = this.options.handlers[job.type] as BackgroundJobHandler<unknown, BackgroundJobOutcomeWithItems>;
      // A lease renewal commits at once, apart from the job's unit of work, so other tasks see it.
      const context: BackgroundJobContext = {
        jobId: job.id,
        attempt: job.attempts,
        logger: this.options.logger,
        renewLease: () => this.options.unitOfWork.runApart(() => this.options.jobs.renewLease(job, new Date(this.now().getTime() + this.options.tuning.leaseMs))),
        trigger: job.trigger,
      };
      // Jobs the handler queues were started by this one (#1861). A job that reads a provider
      // fetches first, with no unit of work open, and its write is the step that runs in the unit.
      // The parts of an `InParts` job that failed: the close answers them as item errors, and the
      // first one's error is what a job none of whose items was done failed of.
      const partsFailed: FailedJobPart[] = [];
      const write: JobWrite<BackgroundJobOutcomeWithItems> = typeof handler === 'function'
        ? () => handler(parsed.data, context)
        : 'fetch' in handler
          ? await this.options.starts.runJobHandler(() => handler.fetch(parsed.data, context))
          : await this.runParts(await this.options.starts.runJobHandler(() => handler.parts(parsed.data, context)), context, refs, partsFailed);
      const run = () => this.options.starts.runJobHandler(write);
      // The jobs the answer queues and its outcome commit together: a try that lost its claim
      // queues none. The handler's writes share that unit of work (#3005), so a handler that throws
      // leaves nothing behind either.
      const record = async (answer: BackgroundJobAnswer<BackgroundJobOutcomeWithItems>): Promise<RecordedTry> => {
        const recorded = await this.recordOutcome(job, answer, partsFailed[0]?.error);
        if (recorded === null) throw new ClaimLostError();
        return recorded;
      };
      const recorded = await this.options.unitOfWork.run(async () => record(await run())).catch((err: unknown) => {
        if (err instanceof ClaimLostError) return null;
        throw err;
      });
      if (recorded === null) {
        this.lostClaim(job);
        return;
      }
      if ('failure' in recorded) {
        // Not one of its items was done: the job failed, and what its close wrote is kept with that.
        recorded.failure.log();
        return;
      }
      const { end: outcome, itemErrorCount } = recorded;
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
      if (itemErrorCount > 0) {
        this.options.logger?.warn({
          action: 'backgroundJobs.completedWithItemErrors',
          data: { ...refs, itemErrorCount, durationMs: this.now().getTime() - startedAt },
        }, 'Background job completed with item errors; nothing runs it again by itself');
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
   * its own, and answers the closing write for the job's unit of work. A failed part is logged,
   * kept in `failed` and the rest still run; the close is told which failed and answers how the
   * job ended. No part's error is thrown (#4476).
   */
  private async runParts(plan: JobParts<BackgroundJobOutcomeWithItems>, context: BackgroundJobContext, refs: Record<string, unknown>, failed: FailedJobPart[]): Promise<JobWrite<BackgroundJobOutcomeWithItems>> {
    const { unitOfWork, starts } = this.options;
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
    return () => plan.close(failed);
  }

  /**
   * Writes a handler's answer: the jobs it queues, then how the try ends on its job (deleted when
   * it kept nothing, waiting when it is not done, and otherwise by the one rule of its items,
   * `endOfItems`: succeeded, completed with item errors, or failed when not one item was done). The
   * caller's unit of work holds every write. Answers how the try ended, or null when this try no
   * longer holds the claim: the caller rolls back, so the jobs are not queued.
   */
  private async recordOutcome(job: BackgroundJob, answer: BackgroundJobAnswer<BackgroundJobOutcomeWithItems>, firstPartError: unknown): Promise<RecordedTry | null> {
    // A job in parts whose type has no items is all or nothing: a failed part fails it of that
    // part's error, whatever its close answered. What the close wrote is kept; its jobs are not queued.
    if (firstPartError !== undefined && this.options.backgroundJobTypeDefinitions.definitionOf(job.type).items === BackgroundJobItemKind.NONE) {
      const failure = this.failureMark(job, { error: errorMessageWithCause(firstPartError), errorType: jobErrorTypeOf(firstPartError), cause: firstPartError });
      return await failure.write() ? { failure } : null;
    }
    const end = answer instanceof QueuesJobs
      ? answer.end(answer.jobs.length === 0 ? 0 : await this.options.jobs.enqueueAll(answer.jobs))
      : answer;
    if (end === DISCARD_BACKGROUND_JOB) return await this.options.jobs.deleteClaimed(job) ? { end, itemErrorCount: 0 } : null;
    if (end instanceof RunAgainLater) return await this.options.jobs.markWaiting(job, { runAt: end.at }) ? { end, itemErrorCount: 0 } : null;
    const { itemErrors, feedRows, ...outcome } = end;
    if (feedRows !== undefined) return this.recordFeedRowsEnd(job, end, { outcome, feedRows });
    const items = itemErrors ?? NO_ITEMS;
    const itemsEnd = endOfItems({ done: items.done, failed: items.failed.length });
    if (itemsEnd === ItemsEnd.COMPLETED) return await this.options.jobs.markSucceeded(job, this.now(), outcome) ? { end, itemErrorCount: 0 } : null;
    const itemErrorCount = items.failed.length;
    const result = { ...outcome.result, ...keptItemErrors(items.failed) };
    if (itemsEnd === ItemsEnd.COMPLETED_WITH_ITEM_ERRORS) {
      return await this.options.jobs.markCompletedWithItemErrors(job, this.now(), { ...outcome, result, itemErrorCount }) ? { end, itemErrorCount } : null;
    }
    const first = items.failed.slice(0, 1).map((item) => `, the first ${item.name}: ${item.error}`).join('');
    const failure = this.failureMark(job, {
      error: `Not one item was done: ${itemErrorCount} failed${first}`,
      errorType: errorTypeOfNoItemDone(items.failed),
      // An `InParts` job failed of its first failed part: a provider that turned it away for now defers the job.
      cause: firstPartError,
      itemErrors: { result, itemErrorCount },
    });
    return await failure.write() ? { failure } : null;
  }

  /**
   * Ends a job that read a provider's feed by its rows (#4494), through the rule its sync run ended
   * by. How many failed is the run's to keep, never the job's: the job holds only how it ended.
   */
  private async recordFeedRowsEnd(
    job: BackgroundJob,
    end: BackgroundJobOutcomeWithItems,
    { outcome, feedRows }: { outcome: BackgroundJobOutcome; feedRows: ItemCounts },
  ): Promise<RecordedTry | null> {
    const rowsEnd = endOfItems(feedRows);
    if (rowsEnd === ItemsEnd.FAILED) {
      const failure = this.failureMark(job, { error: `Not one of the ${feedRows.failed} rows the provider sent could be used`, errorType: JobErrorType.NO_ITEM_DONE, cause: undefined });
      return await failure.write() ? { failure } : null;
    }
    const marked = rowsEnd === ItemsEnd.COMPLETED
      ? await this.options.jobs.markSucceeded(job, this.now(), outcome)
      : await this.options.jobs.markCompletedWithItemErrors(job, this.now(), { ...outcome, result: outcome.result ?? {}, itemErrorCount: 0 });
    return marked ? { end, itemErrorCount: feedRows.failed } : null;
  }

  /**
   * Fails the sync runs a given-up job left IN_PROGRESS (#1828), when its type records them; answers
   * how many, or null when its type records none or the write failed. The job is FAILED already, so
   * a failure here is logged, not thrown.
   */
  private async failAbandonedRuns(job: BackgroundJob): Promise<number | null> {
    const abandonedRuns = this.options.abandonedRuns;
    if (abandonedRuns === undefined || !this.options.backgroundJobTypeDefinitions.definitionOf(job.type).recordsSyncRuns) return null;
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

  /** Records a try that threw, in a unit of work of its own: the handler's unit has rolled back. */
  private async recordFailure(job: BackgroundJob, err: unknown): Promise<void> {
    const error = errorMessageWithCause(err);
    const errorType = jobErrorTypeOf(err);
    const failure = this.failureMark(job, { error, errorType, cause: err });
    try {
      if (!await this.options.unitOfWork.run(() => failure.write())) {
        this.lostClaim(job);
        return;
      }
      failure.log();
    } catch (recordErr) {
      // The lease lapses and the job is tried again.
      this.options.logger?.error({
        action: 'backgroundJobs.recordFailure',
        data: { jobId: job.id, type: job.type, attempt: job.attempts, error, errorType, recordError: errorMessageWithCause(recordErr) },
      }, 'Could not record a background job failure');
    }
  }

  /**
   * How a failed try is marked on its job, and its one log line: the one place that decides what
   * runs a failed job again. A cause that asks to run later (a provider's rate limit) queues the
   * job again for then without counting the try. Otherwise the type's `rerunBy` decides
   * (`whoRerunsFailedJob`): the queue tries follow-up work again after each wait of `rerun`, and
   * work a schedule or a person starts is FAILED at once. `write` runs in the caller's unit of work
   * and answers whether this try still held the claim; `log` is for once that unit has committed.
   */
  private failureMark(job: BackgroundJob, failed: { error: string; errorType: JobErrorType; cause: unknown; itemErrors?: { result: Record<string, unknown>; itemErrorCount: number } }): FailureMark {
    const { error, errorType, cause } = failed;
    const rerunBy = whoRerunsFailedJob(this.options.backgroundJobTypeDefinitions.definitionOf(job.type), job.startedAs);
    const refs = { jobId: job.id, type: job.type, attempt: job.attempts, error, errorType, rerunBy, itemErrorCount: failed.itemErrors?.itemErrorCount ?? 0 };
    const permanent = cause instanceof PermanentBackgroundJobError;
    const deferUntil = permanent ? null : jobDeferredUntilOf(cause);
    if (deferUntil !== null) {
      return {
        write: () => this.options.jobs.markDeferred(job, { runAt: deferUntil, error, errorType }),
        log: () => this.options.logger?.warn({
          action: 'backgroundJobs.deferred',
          data: { ...refs, deferUntil: deferUntil.toISOString() },
        }, 'Background job was turned away for now; it will run again then, and the try does not count'),
      };
    }
    // The delay before the next try, none once every retry is spent. Only the queue tries again.
    const retryInMs = rerunBy === BackgroundJobRerunBy.QUEUE && !permanent ? this.options.tuning.retryDelaysMs[job.attempts - 1] : undefined;
    if (retryInMs !== undefined) {
      return {
        write: () => this.options.jobs.markRetry(job, { runAt: new Date(this.now().getTime() + retryInMs), error, errorType }),
        log: () => this.options.logger?.warn({ action: 'backgroundJobs.retry', data: { ...refs, retryInMs } }, 'Background job failed; it will be tried again'),
      };
    }
    return {
      write: () => this.options.jobs.markFailed(job, { error, errorType, completedAt: this.now(), ...failed.itemErrors }),
      log: () => this.options.logger?.error({ action: 'backgroundJobs.failed', data: refs }, 'Background job failed; the job runner will not run it again'),
    };
  }
}

/** A job with no items: every job whose handler answers no item errors. */
const NO_ITEMS: BackgroundJobItemsAnswer = { done: 0, failed: [] };

/** How a failed try is marked and logged (`BackgroundJobRunner.failureMark`). */
interface FailureMark {
  write: () => Promise<boolean>;
  log: () => void;
}

/** What a try's unit of work recorded: how it ended, or that it failed because not one of its items was done. */
type RecordedTry =
  | { end: BackgroundJobEnd<BackgroundJobOutcomeWithItems>; itemErrorCount: number }
  | { failure: FailureMark };

/** Thrown inside a job's unit of work when its try lost the claim, so the handler's writes roll back. */
class ClaimLostError extends Error {
  constructor() {
    super('This try of the job lost its claim');
    this.name = 'ClaimLostError';
  }
}
