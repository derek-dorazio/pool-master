/**
 * How every sync service calls a provider (league model slice 1c): paced locally to its share of
 * the provider's rate limit, retried by cockatiel, and paused by a circuit breaker during a storm
 * of 429s. A provider's HTTP client makes one attempt per call and says what its failure was; this
 * policy is the only retry layer.
 *
 * - Pacing: each task holds itself to `requestsPerMinute / maxTasks`, the provider's limit shared
 *   evenly by the most tasks that run background work at once. The limit comes with each request,
 *   from the Provider row the work that makes it just read (#1997, #3383), so an edit takes effect
 *   at the next piece of work without a restart; the jobs one task runs at once share its one pace.
 * - Retry: a 5xx or a dropped connection is tried again after each wait of the config's `failFast`
 *   profile, all in under a second. A try that timed out is not: the provider is not answering, and
 *   the queue makes the call again.
 * - Rate limit: a 429 never spends those tries. One that names a Retry-After within the longest wait
 *   is waited out, once in a whole call, and the call made again with the retry's tries afresh; any
 *   other ends the call.
 * - Breaker: a few 429s in a row open the provider's circuit for a while; calls meanwhile are
 *   refused without reaching the provider.
 *
 * A call the open circuit refuses, a 429 that names no wait or a longer one, and a 429 that is
 * still a 429 after the wait it asked for end as `ProviderRateLimitedError`: the job's try ends
 * RATE_LIMITED and is queued again for when the provider will answer, without counting toward its
 * attempts.
 */

import { type ProviderCode, JobErrorType } from '@poolmaster/shared/domain';

import {
  BrokenCircuitError,
  ConsecutiveBreaker,
  DelegateBackoff,
  circuitBreaker,
  handleWhen,
  retry,
  wrap,
  type IRetryBackoffContext,
} from 'cockatiel';
import type { Clock } from '../../../core/clock';
import { retryAfterWaits } from '../../../core/call-retry';
import type { ClassifiedJobError, DeferredJobError } from '../../background-jobs/job-error-type';

/** What a failed attempt says about trying again. */
export const ProviderFailureKind = {
  /** The provider refused for load: a 429. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** The provider failed for a moment: a 5xx, a dropped connection. */
  TRANSIENT: 'TRANSIENT',
  /** Trying again at once is no use: a timeout, any other status, or a body that breaks the contract. */
  FINAL: 'FINAL',
} as const;
export type ProviderFailureKind = (typeof ProviderFailureKind)[keyof typeof ProviderFailureKind];

/** An error a provider client throws for one failed attempt, saying what kind of failure it was. */
export interface ProviderCallFailure {
  readonly providerFailure: ProviderFailureKind;
  /** The wait a 429's Retry-After named, in milliseconds; null when it named none. */
  readonly retryAfterMs: number | null;
}

/** The call policy's part of the system config. */
export interface ProviderCallPolicyTuning {
  /** The most tasks that run background work at once, each taking an even share of the limit. */
  readonly maxTasks: number;
  /** The wait before each retry of a failed call; once they are spent the call fails. */
  readonly retryWaitsMs: readonly number[];
  /** The longest Retry-After one call waits out. */
  readonly rateLimitMaxWaitMs: number;
  /** 429s in a row that open the provider's circuit. */
  readonly breakerRefusals: number;
  /** How long an open circuit refuses calls before letting one through to test the provider. */
  readonly breakerOpenMs: number;
}

/** A provider client's part of the system config, which the composition root hands it (`providerCallTuning`). */
export interface ProviderCallTuning extends ProviderCallPolicyTuning {
  /** How long one try may take; a try that reaches it ends the call. */
  readonly timeoutMs: number;
}

/**
 * The provider refused this call for load, and retrying now would only be refused again: the job
 * is queued again for `deferUntil`, without counting the try toward its attempts.
 */
export class ProviderRateLimitedError extends Error implements ClassifiedJobError, DeferredJobError {
  readonly jobErrorType = JobErrorType.RATE_LIMITED;

  constructor(
    readonly providerCode: ProviderCode,
    readonly deferUntil: Date,
    reason: string,
    options?: { cause?: unknown },
  ) {
    super(`${providerCode} is rate limiting PoolMaster (${reason}); try again after ${deferUntil.toISOString()}`, options);
    this.name = 'ProviderRateLimitedError';
  }
}

export interface ProviderCallPolicyOptions {
  /** The provider, for the refusal's message. */
  providerCode: ProviderCode;
  tuning: ProviderCallPolicyTuning;
  /** The clock the pacing and the breaker's deferrals read (#3082); the wait, injectable so it is testable without real time. */
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** Told of each call that ended rate limited and each that was answered, for the rate-limit finding. */
  rateLimits?: ProviderRateLimitObserver;
}

/**
 * What hears how a provider's calls end (league model 1c): a call the rate limit turned away, and
 * a call the provider answered. Both are told synchronously and must not throw or wait.
 */
export interface ProviderRateLimitObserver {
  refused(): void;
  answered(): void;
}

function isProviderCallFailure(error: unknown): error is Error & ProviderCallFailure {
  if (!(error instanceof Error)) return false;
  const kind = (error as Partial<ProviderCallFailure>).providerFailure;
  return kind === ProviderFailureKind.RATE_LIMITED || kind === ProviderFailureKind.TRANSIENT || kind === ProviderFailureKind.FINAL;
}

function isRateLimited(error: unknown): error is Error & ProviderCallFailure {
  return isProviderCallFailure(error) && error.providerFailure === ProviderFailureKind.RATE_LIMITED;
}

function isTransient(error: unknown): boolean {
  return isProviderCallFailure(error) && error.providerFailure === ProviderFailureKind.TRANSIENT;
}

/** The wait a 429 asked for; null for any other failure, and for a 429 that named none. */
function retryAfterOf(error: unknown): number | null {
  return isRateLimited(error) ? error.retryAfterMs : null;
}

/**
 * One provider's pacing, retries and breaker. Built once per Provider code as the task starts, so
 * it is shared by every job on the task. It holds no number of the Provider's row (#3383): each
 * call brings the row's limit, as the work that makes the call just read it.
 */
export class ProviderCallPolicy {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** When the next request may start; requests reserve their slot in call order. */
  private nextSlotAt = 0;
  /** When the circuit last opened, on the same clock cockatiel reads. */
  private openedAt = 0;
  private readonly policy;

  constructor(private readonly options: ProviderCallPolicyOptions) {
    const { maxTasks, retryWaitsMs, rateLimitMaxWaitMs, breakerRefusals, breakerOpenMs } = options.tuning;
    if (!Number.isInteger(maxTasks) || maxTasks < 1) {
      throw new Error(`The background task pool's maximum task count must be a whole number of at least 1, not ${String(maxTasks)}.`);
    }
    this.now = () => options.now().getTime();
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));

    const breaker = circuitBreaker(handleWhen(isRateLimited), {
      halfOpenAfter: breakerOpenMs,
      breaker: new ConsecutiveBreaker(breakerRefusals),
    });
    // cockatiel decides when the circuit half-opens from the real wall clock (Date.now()), not
    // from the injected clock. The app wires the injected clock to the wall clock, so in production
    // the deferral read here matches the moment the breaker half-opens. A test that injects a fake
    // clock gets deferrals on its fake time while the breaker still reopens on real time: such a
    // test must not expect the two to line up.
    breaker.onBreak(() => { this.openedAt = this.now(); });
    // Outermost, so one call waits once however its answers mix 429s with 5xxs: a provider still refusing after the wait it asked for is left to the queue.
    const rateLimitWait = retry(handleWhen((error) => {
      const retryAfterMs = retryAfterOf(error);
      return retryAfterMs !== null && retryAfterMs <= rateLimitMaxWaitMs;
    }), {
      maxAttempts: 1,
      backoff: new DelegateBackoff((context: IRetryBackoffContext<unknown>) => ('error' in context.result ? retryAfterOf(context.result.error) : null) ?? 0),
    });
    this.policy = wrap(rateLimitWait, retryAfterWaits(retryWaitsMs, isTransient), breaker);
  }

  /**
   * The gap this task keeps between the starts of two requests to the provider at this limit, the
   * provider plan's requests a minute shared by the tasks; a limit that is not a whole number of at
   * least 1 is refused.
   */
  intervalMs(requestsPerMinute: number): number {
    if (!Number.isInteger(requestsPerMinute) || requestsPerMinute < 1) {
      throw new Error(`${this.options.providerCode} requestsPerMinute must be a whole number of at least 1, not ${String(requestsPerMinute)}.`);
    }
    return Math.ceil((60_000 * this.options.tuning.maxTasks) / requestsPerMinute);
  }

  /**
   * Runs one provider request under the pacing, retries and breaker, paced to `requestsPerMinute`,
   * the Provider row's limit as the caller read it. `attempt` is tried once each time, told which
   * try of the call it is (1 for the first) so its failure can say so: the one that ends the call is
   * what its job and sync run record. A bad limit is refused before anything is tried.
   */
  async execute<T>(attempt: (tryNumber: number) => Promise<T>, requestsPerMinute: number): Promise<T> {
    const intervalMs = this.intervalMs(requestsPerMinute);
    let tries = 0;
    try {
      const answer = await this.policy.execute(async () => {
        await this.takeSlot(intervalMs);
        tries += 1;
        return attempt(tries);
      });
      this.options.rateLimits?.answered();
      return answer;
    } catch (error) {
      const refusal = this.refusalOf(error);
      if (refusal === null) throw error;
      this.options.rateLimits?.refused();
      throw refusal;
    }
  }

  /** The rate-limited endings, as the error that defers the job; anything else stays as it was. */
  private refusalOf(error: unknown): ProviderRateLimitedError | null {
    const { providerCode, tuning: { rateLimitMaxWaitMs, breakerOpenMs } } = this.options;
    if (error instanceof BrokenCircuitError) {
      return new ProviderRateLimitedError(providerCode, new Date(this.openedAt + breakerOpenMs), 'its circuit is open after repeated 429s', { cause: error });
    }
    if (!isRateLimited(error)) return null;
    const { retryAfterMs } = error;
    if (retryAfterMs === null) return new ProviderRateLimitedError(providerCode, new Date(this.now() + breakerOpenMs), 'a 429 that named no wait', { cause: error });
    const reason = retryAfterMs > rateLimitMaxWaitMs ? 'a 429 asked for a longer wait than one call makes' : 'still 429 after the wait it asked for';
    return new ProviderRateLimitedError(providerCode, new Date(this.now() + retryAfterMs), reason, { cause: error });
  }

  /** Waits for the next free slot under this task's share of the limit, then holds it. */
  private async takeSlot(intervalMs: number): Promise<void> {
    const now = this.now();
    const startAt = Math.max(now, this.nextSlotAt);
    this.nextSlotAt = startAt + intervalMs;
    if (startAt > now) {
      await this.sleep(startAt - now);
    }
  }
}
