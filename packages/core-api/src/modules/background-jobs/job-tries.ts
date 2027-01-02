/**
 * Everything around one try of claimed work (#4552): the one piece of code the job runner calls for
 * a job and for a job's item, so a job and an item are leased, retried, deferred, left waiting,
 * failed and given up by the same rules and the same lines.
 *
 * It decides:
 * - the error's kind (`jobErrorTypeOf`) and the wait an error asks for (`jobDeferredUntilOf`);
 * - the next try, through `whoRerunsFailedJob(definition, startedAs)` and the system config's
 *   `rerun` waits. An item's tries go by its job's type and its job's `startedAs`;
 * - the lease, its renewal, and the give-up when every lease lapsed;
 * - the one structured log line per failed try.
 *
 * It writes through the delivery port's `TryDelivery`, which jobs and items each implement, and
 * knows nothing else of either: what a try's work is, and how a finished try is recorded, stay with
 * the caller. The wait that does not count as a try (`RunAgainLater`) is the caller's to answer and
 * this piece's to write (`waiting`).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { BackgroundJobTypeDefinitionReader, TryDelivery, UnitOfWork } from '@poolmaster/shared/db';
import { BackgroundJobRerunBy, JobErrorType, whoRerunsFailedJob, type BackgroundJobType, type JobStartedAs } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { errorMessageWithCause } from '../../core/error-message';
import { PermanentBackgroundJobError, type RunAgainLater } from './background-job-outcome';
import { jobDeferredUntilOf, jobErrorTypeOf } from './job-error-type';

/** What is tried: a claimed job, or a claimed item. */
interface TriedClaim {
  id: string;
  /** Tries so far, counting the one in progress. */
  attempts: number;
}

/** The job whose type and start decide who runs a failed try again: the job itself, or an item's job. */
export interface TryRules {
  type: BackgroundJobType;
  startedAs: JobStartedAs;
}

/** The system config's part a try reads. */
export interface JobTriesTuning {
  /** The wait after each failed try before the next; once they are spent, the work is FAILED. */
  readonly retryDelaysMs: readonly number[];
  /** A claim holds its work this long; past it the work is due again on any task. */
  readonly leaseMs: number;
}

/** The log lines of a try, in the words of what is tried: the actions and messages differ, the rules do not. */
export interface TryWords {
  readonly gaveUpError: string;
  readonly abandoned: { action: string; message: string };
  readonly claimLost: { action: string; message: string };
  readonly recordFailure: { action: string; message: string };
  readonly deferred: { action: string; message: string };
  readonly retry: { action: string; message: string };
  readonly failed: { action: string; message: string };
  readonly waiting: { action: string; message: string };
}

/** What a failure for good writes: the error, its kind, and when. */
export interface TryFailedForGood {
  error: string;
  errorType: JobErrorType;
  completedAt: Date;
}

/** How a failed try is marked and logged (`JobTries.failureMark`). */
export interface FailureMark {
  /** Writes the mark in the caller's unit of work; false when this try no longer held the claim. */
  write: () => Promise<boolean>;
  /** The try's one log line, for once that unit of work has committed. */
  log: () => void;
}

export interface JobTriesOptions<Claim extends TriedClaim> {
  store: TryDelivery<Claim>;
  /** What each job type is (#4422): who runs a failed job of it again (#4476). */
  backgroundJobTypeDefinitions: Pick<BackgroundJobTypeDefinitionReader, 'definitionOf'>;
  unitOfWork: UnitOfWork;
  tuning: JobTriesTuning;
  words: TryWords;
  /** What a log line names the claimed work by. */
  refsOf: (claim: Claim) => Record<string, unknown>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

export class JobTries<Claim extends TriedClaim> {
  constructor(private readonly options: JobTriesOptions<Claim>) {}

  /**
   * Whether every lease on this work lapsed: only a lease that ran out again and again gets a claim
   * past the retries, since each task running it stopped mid-run.
   */
  leasesKeptLapsing(claim: Claim): boolean {
    return claim.attempts > this.options.tuning.retryDelaysMs.length + 1;
  }

  /** Gives the work up FAILED, Timeout, in a unit of work of its own; false when the claim was lost, which it logs. */
  async giveUp(claim: Claim): Promise<boolean> {
    const failed = { error: this.options.words.gaveUpError, errorType: JobErrorType.TIMEOUT, completedAt: this.options.now() };
    if (await this.options.unitOfWork.run(() => this.options.store.markFailed(claim, failed))) return true;
    this.lostClaim(claim);
    return false;
  }

  /** The log line of work given up, with anything the caller did about it. */
  logGivenUp(claim: Claim, data: Record<string, unknown> = {}): void {
    const { action, message } = this.options.words.abandoned;
    this.options.logger?.error({ action, data: { ...this.options.refsOf(claim), ...data } }, message);
  }

  /**
   * Holds this try's claim for another lease from now (#1819). It commits at once, apart from the
   * try's unit of work, so other tasks see it; false means another task has claimed the work.
   */
  renewLease(claim: Claim): Promise<boolean> {
    return this.options.unitOfWork.runApart(() => this.options.store.renewLease(claim, new Date(this.options.now().getTime() + this.options.tuning.leaseMs)));
  }

  /** Until when a claim made now holds its work. */
  leaseFromNow(now: Date): Date {
    return new Date(now.getTime() + this.options.tuning.leaseMs);
  }

  /**
   * This try outran its lease and the work was claimed again: the newer attempt's outcome stands,
   * so this one's is not written.
   */
  lostClaim(claim: Claim): void {
    const { action, message } = this.options.words.claimLost;
    this.options.logger?.warn({ action, data: this.options.refsOf(claim) }, message);
  }

  /**
   * Writes a wait that is no failure (`RunAgainLater`), in the caller's unit of work: the work is
   * queued again for then and the try does not count. False when the claim was lost.
   */
  waiting(claim: Claim, wait: RunAgainLater): Promise<boolean> {
    return this.options.store.markWaiting(claim, { runAt: wait.at });
  }

  /** The log line of a wait, for once its unit of work has committed. */
  logWaiting(claim: Claim, wait: RunAgainLater): void {
    const { action, message } = this.options.words.waiting;
    this.options.logger?.info({ action, data: { ...this.options.refsOf(claim), runAgainAt: wait.at.toISOString(), reason: wait.reason } }, message);
  }

  /** Records a try that threw, in a unit of work of its own: the try's unit has rolled back. */
  async recordFailure(claim: Claim, rules: TryRules, err: unknown, refs?: Record<string, unknown>): Promise<void> {
    const error = errorMessageWithCause(err);
    const errorType = jobErrorTypeOf(err);
    const failure = this.failureMark(claim, rules, { error, errorType, cause: err, refs });
    try {
      if (!await this.options.unitOfWork.run(() => failure.write())) {
        this.lostClaim(claim);
        return;
      }
      failure.log();
    } catch (recordErr) {
      // The lease lapses and the work is tried again.
      const { action, message } = this.options.words.recordFailure;
      this.options.logger?.error({
        action,
        data: { ...this.options.refsOf(claim), error, errorType, recordError: errorMessageWithCause(recordErr) },
      }, message);
    }
  }

  /**
   * How a failed try is marked, and its one log line: the one place that decides what runs failed
   * work again. A cause that asks to run later (a provider's rate limit) queues it again for then
   * without counting the try. Otherwise the job type's `rerunBy` decides (`whoRerunsFailedJob`):
   * the queue tries follow-up work again after each wait of `rerun`, and work a schedule or a
   * person starts is FAILED at once. `write` runs in the caller's unit of work and answers whether
   * this try still held the claim; `log` is for once that unit has committed. A caller that keeps
   * more with a failure for good (a job's failed items) writes it itself, through `failWith`.
   */
  failureMark(claim: Claim, rules: TryRules, failed: { error: string; errorType: JobErrorType; cause: unknown; failWith?: (failed: TryFailedForGood) => Promise<boolean>; refs?: Record<string, unknown> }): FailureMark {
    const { store, words, logger, tuning, now } = this.options;
    const { error, errorType, cause } = failed;
    const rerunBy = whoRerunsFailedJob(this.options.backgroundJobTypeDefinitions.definitionOf(rules.type), rules.startedAs);
    const refs = { ...this.options.refsOf(claim), error, errorType, rerunBy, ...failed.refs };
    const permanent = cause instanceof PermanentBackgroundJobError;
    const deferUntil = permanent ? null : jobDeferredUntilOf(cause);
    if (deferUntil !== null) {
      return {
        write: () => store.markDeferred(claim, { runAt: deferUntil, error, errorType }),
        log: () => logger?.warn({ action: words.deferred.action, data: { ...refs, deferUntil: deferUntil.toISOString() } }, words.deferred.message),
      };
    }
    // The delay before the next try, none once every retry is spent. Only the queue tries again.
    const retryInMs = rerunBy === BackgroundJobRerunBy.QUEUE && !permanent ? tuning.retryDelaysMs[claim.attempts - 1] : undefined;
    if (retryInMs !== undefined) {
      return {
        write: () => store.markRetry(claim, { runAt: new Date(now().getTime() + retryInMs), error, errorType }),
        log: () => logger?.warn({ action: words.retry.action, data: { ...refs, retryInMs } }, words.retry.message),
      };
    }
    return {
      write: () => (failed.failWith ?? ((forGood) => store.markFailed(claim, forGood)))({ error, errorType, completedAt: now() }),
      log: () => logger?.error({ action: words.failed.action, data: refs }, words.failed.message),
    };
  }
}

/** Thrown inside a try's unit of work when the try lost its claim, so its writes roll back. */
export class ClaimLostError extends Error {
  constructor() {
    super('This try lost its claim');
    this.name = 'ClaimLostError';
  }
}
