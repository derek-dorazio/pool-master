import { expect } from '@jest/globals';
import { JobErrorType, ProviderCode } from '@poolmaster/shared/domain';
import {
  ProviderCallPolicy,
  ProviderFailureKind,
  ProviderRateLimitedError,
  type ProviderCallFailure,
  type ProviderCallPolicyOptions,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { jobDeferredUntilOf, jobErrorTypeOf } from '../../../packages/core-api/src/modules/background-jobs/job-error-type';
import { instanceOf } from '../../support/narrow';
import { TEST_PROVIDER_CALL_TUNING } from '../../support/system-config';

const START = new Date('2026-11-24T12:00:00.000Z').getTime();

/** One failed attempt, as a provider client throws it. */
class AttemptFailure extends Error implements ProviderCallFailure {
  constructor(readonly providerFailure: ProviderFailureKind, readonly retryAfterMs: number | null = null) {
    super(`attempt failed: ${providerFailure}`);
  }
}
const rateLimited = (retryAfterMs: number | null = null) => new AttemptFailure(ProviderFailureKind.RATE_LIMITED, retryAfterMs);
const transient = () => new AttemptFailure(ProviderFailureKind.TRANSIENT);
const final = () => new AttemptFailure(ProviderFailureKind.FINAL);

/**
 * An attempt that answers each of `replies` in turn, an Error being thrown, and records when
 * (on the fake clock) each try started.
 */
function scripted(replies: Array<string | Error>) {
  const startedAt: number[] = [];
  const queue = [...replies];
  const attempt = jest.fn(() => {
    startedAt.push(Date.now());
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error('no more replies'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { attempt, startedAt, gaps: () => startedAt.slice(1).map((at, index) => at - startedAt[index]) };
}

/** Runs the fake clock until `promise` settles, and answers how it settled and when. */
async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown; at: number }> {
  let outcome: { value?: T; error?: unknown; at: number } | undefined;
  promise.then((value) => { outcome = { value, at: Date.now() }; }, (error: unknown) => { outcome = { error, at: Date.now() }; });
  for (let step = 0; step < 1_000 && outcome === undefined; step += 1) {
    await jest.advanceTimersByTimeAsync(1_000);
  }
  if (outcome === undefined) throw new Error('the call never settled');
  return outcome;
}

/**
 * A policy whose calls bring `requestsPerMinute` as the Provider row's limit unless a call names
 * its own, as each call does from the row its work read (#3383).
 */
function policy({ requestsPerMinute = 6_000, maxTasks = 1, ...options }: Partial<ProviderCallPolicyOptions> & { requestsPerMinute?: number; maxTasks?: number } = {}) {
  const calls = new ProviderCallPolicy({ providerCode: ProviderCode.TEST_DATA, now: () => new Date(), tuning: { ...TEST_PROVIDER_CALL_TUNING, maxTasks }, ...options });
  return {
    execute: <T>(attempt: (tryNumber: number) => Promise<T>, limit: number = requestsPerMinute) => calls.execute(attempt, limit),
    intervalMs: (limit: number = requestsPerMinute) => calls.intervalMs(limit),
  };
}

describe('provider call policy (league model 1c)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: START });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('pacing', () => {
    /** A clock that only moves when the policy waits, so pacing is read exactly. */
    function virtualClock() {
      let now = START;
      return { now: () => new Date(now), ms: () => now, sleep: (ms: number) => { now += ms; return Promise.resolve(); } };
    }

    it('spaces one task\'s requests to the provider\'s whole limit when one task runs background work', async () => {
      const clock = virtualClock();
      const calls = policy({ requestsPerMinute: 60, maxTasks: 1, ...clock });
      const at: number[] = [];

      for (let call = 0; call < 3; call += 1) await calls.execute(() => { at.push(clock.ms()); return Promise.resolve('ok'); });

      expect(calls.intervalMs()).toBe(1_000);
      expect(at.map((time) => time - START)).toEqual([0, 1_000, 2_000]);
    });

    it('holds each task to an even share of the limit, so three tasks at 60 a minute each start a request every 3 seconds', async () => {
      const clock = virtualClock();
      const calls = policy({ requestsPerMinute: 60, maxTasks: 3, ...clock });
      const at: number[] = [];

      await calls.execute(() => { at.push(clock.ms()); return Promise.resolve('ok'); });
      await calls.execute(() => { at.push(clock.ms()); return Promise.resolve('ok'); });

      expect(calls.intervalMs()).toBe(3_000);
      expect(at[1] - at[0]).toBe(3_000);
    });

    it('paces each request by the limit that call brings, so a Providers page edit paces the next piece of work', async () => {
      const clock = virtualClock();
      const calls = policy(clock);
      const at: number[] = [];
      const call = () => { at.push(clock.ms()); return Promise.resolve('ok'); };

      await calls.execute(call, 60);
      await calls.execute(call, 60);
      await calls.execute(call, 6);
      await calls.execute(call, 6);

      // The third's slot was reserved at the old pace; the gap after it is the new one.
      expect(at.map((time) => time - START)).toEqual([0, 1_000, 2_000, 12_000]);
      expect(calls.intervalMs(6)).toBe(10_000);
    });

    it.each([0, 2.5, -1])('refuses a request that brings a limit of %s, sending nothing', async (requestsPerMinute) => {
      const calls = policy(virtualClock());
      const attempt = jest.fn(() => Promise.resolve('ok'));

      await expect(calls.execute(attempt, requestsPerMinute)).rejects.toThrow(`TEST_DATA requestsPerMinute must be a whole number of at least 1, not ${String(requestsPerMinute)}.`);
      expect(attempt).not.toHaveBeenCalled();
    });

    it('gives calls made together consecutive slots, so jobs sharing a task share its one pace', async () => {
      const waits: number[] = [];
      const calls = policy({ requestsPerMinute: 60, now: () => new Date(START), sleep: (ms) => { waits.push(ms); return Promise.resolve(); } });

      await Promise.all([1, 2, 3].map(() => calls.execute(() => Promise.resolve('ok'))));

      expect(waits).toEqual([1_000, 2_000]);
    });

    it.each([0, 1.5])('refuses a task pool maximum of %s', (maxTasks) => {
      expect(() => policy({ maxTasks })).toThrow('maximum task count must be a whole number of at least 1');
    });

    it('waits on real time when no clock is given', async () => {
      const calls = policy({ requestsPerMinute: 60 });
      const { attempt, gaps } = scripted(['a', 'b']);

      await settle(calls.execute(attempt));
      await settle(calls.execute(attempt));

      expect(gaps()).toEqual([1_000]);
    });
  });

  describe('retries', () => {
    it('tries a call again after a 5xx once each wait of the fail-fast profile has passed, 100, 200, then 400 ms, telling each try its number', async () => {
      const { attempt, gaps } = scripted([transient(), transient(), transient(), 'ok']);
      const tries: number[] = [];

      const outcome = await settle(policy().execute((tryNumber) => { tries.push(tryNumber); return attempt(); }));

      expect(outcome.value).toBe('ok');
      expect(gaps()).toEqual([100, 200, 400]);
      expect(tries).toEqual([1, 2, 3, 4]);
    });

    it('waits the Retry-After a 429 names before trying again', async () => {
      const { attempt, gaps } = scripted([rateLimited(7_000), 'ok']);

      const outcome = await settle(policy().execute(attempt));

      expect(outcome.value).toBe('ok');
      expect(gaps()).toEqual([7_000]);
    });

    it('throws the last failure of a call whose provider kept failing, once three retries have run out, so it stays a provider error', async () => {
      const last = transient();
      const { attempt } = scripted([transient(), transient(), transient(), last]);

      const outcome = await settle(policy().execute(attempt));

      expect(outcome.error).toBe(last);
      expect(attempt).toHaveBeenCalledTimes(TEST_PROVIDER_CALL_TUNING.retryWaitsMs.length + 1);
    });

    it('never retries a failure that would answer the same, such as a 401', async () => {
      const refusal = final();
      const { attempt } = scripted([refusal]);

      const outcome = await settle(policy().execute(attempt));

      expect(outcome.error).toBe(refusal);
      expect(attempt).toHaveBeenCalledTimes(1);
    });

    it('never retries an error that does not say what kind of failure it is', async () => {
      const bug = new TypeError('undefined is not a function');
      const { attempt } = scripted([bug]);

      expect((await settle(policy().execute(attempt))).error).toBe(bug);
      expect(attempt).toHaveBeenCalledTimes(1);
    });
  });

  describe('rate-limited endings', () => {
    it('waits out one Retry-After and ends a call still 429 after it as rate limited, deferring the job by the last Retry-After without counting the try', async () => {
      const { attempt, startedAt } = scripted([rateLimited(2_000), rateLimited(20_000)]);

      const { error } = await settle(policy().execute(attempt));

      const refusal = instanceOf(error, ProviderRateLimitedError);
      expect(startedAt.map((at) => at - START)).toEqual([0, 2_000]);
      expect(refusal.message).toContain('still 429 after the wait it asked for');
      expect(refusal.deferUntil.getTime()).toBe(startedAt[1] + 20_000);
      expect(jobErrorTypeOf(refusal)).toBe(JobErrorType.RATE_LIMITED);
      expect(jobDeferredUntilOf(refusal)).toEqual(refusal.deferUntil);
    });

    it('waits out one Retry-After in a whole call, so a feed mixing 429s and 503s ends rate limited at its second 429', async () => {
      const { attempt, gaps } = scripted([rateLimited(2_000), transient(), rateLimited(3_000), 'never asked']);

      const { error } = await settle(policy().execute(attempt));

      expect(gaps()).toEqual([2_000, 100]);
      expect(instanceOf(error, ProviderRateLimitedError).message).toContain('still 429 after the wait it asked for');
    });

    it('still waits out a 429 that comes after a 503, then starts the retry waits over', async () => {
      const { attempt, gaps } = scripted([transient(), rateLimited(2_000), transient(), 'ok']);

      const { value } = await settle(policy().execute(attempt));

      expect(value).toBe('ok');
      expect(gaps()).toEqual([100, 2_000, 100]);
    });

    it('spends no retry on a 429 that names no wait: the call ends at once and its job is deferred by the breaker\'s pause', async () => {
      const { attempt } = scripted([rateLimited()]);

      const { error } = await settle(policy().execute(attempt));

      const refusal = instanceOf(error, ProviderRateLimitedError);
      expect(attempt).toHaveBeenCalledTimes(1);
      expect(refusal.message).toContain('a 429 that named no wait');
      expect(refusal.deferUntil.getTime()).toBe(START + TEST_PROVIDER_CALL_TUNING.breakerOpenMs);
    });

    it('ends a 429 asking for a longer wait than one call makes at once, deferring the job until then', async () => {
      const longWait = TEST_PROVIDER_CALL_TUNING.rateLimitMaxWaitMs + 1_000;
      const { attempt } = scripted([rateLimited(longWait)]);

      const { error } = await settle(policy().execute(attempt));

      expect(attempt).toHaveBeenCalledTimes(1);
      const refusal = instanceOf(error, ProviderRateLimitedError);
      expect(refusal.deferUntil.getTime()).toBe(START + longWait);
      expect(refusal.message).toContain('a longer wait than one call makes');
    });

    it('opens the provider\'s circuit after five 429s in a row and refuses calls without reaching it until the pause ends', async () => {
      const calls = policy();
      for (let call = 0; call < 3; call += 1) await settle(calls.execute(scripted([rateLimited()]).attempt));
      const last = scripted([rateLimited(1_000), rateLimited(1_000)]);
      const { error: opening } = await settle(calls.execute(last.attempt));
      // The fifth 429 is the last call's second try.
      const openedAt = last.startedAt[1];

      const refused = scripted(['never sent']);
      const { error } = await settle(calls.execute(refused.attempt));

      expect(instanceOf(opening, ProviderRateLimitedError).message).toContain('still 429');
      expect(refused.attempt).not.toHaveBeenCalled();
      const refusal = instanceOf(error, ProviderRateLimitedError);
      expect(refusal.message).toContain('its circuit is open');
      expect(refusal.deferUntil.getTime()).toBe(openedAt + TEST_PROVIDER_CALL_TUNING.breakerOpenMs);

      // Once the pause has passed, one call is let through to test the provider, and an answer closes the circuit.
      jest.setSystemTime(openedAt + TEST_PROVIDER_CALL_TUNING.breakerOpenMs);
      const after = scripted(['ok', 'ok']);
      expect((await settle(calls.execute(after.attempt))).value).toBe('ok');
      expect((await settle(calls.execute(after.attempt))).value).toBe('ok');
    });

    it('keeps the circuit closed through 5xx failures, which are no sign of a rate limit', async () => {
      const calls = policy();
      for (let call = 0; call < 2; call += 1) {
        await settle(calls.execute(scripted([transient(), transient(), transient(), transient()]).attempt));
      }

      const next = scripted(['ok']);
      expect((await settle(calls.execute(next.attempt))).value).toBe('ok');
    });
  });
  describe('telling the rate-limit finding how calls end', () => {
    function observed() {
      const told: string[] = [];
      return { told, rateLimits: { refused: () => { told.push('refused'); }, answered: () => { told.push('answered'); } } };
    }

    it('tells of each answered call, a retried one included, once', async () => {
      const { told, rateLimits } = observed();
      const calls = policy({ rateLimits });

      await settle(calls.execute(scripted(['ok']).attempt));
      await settle(calls.execute(scripted([rateLimited(1_000), 'ok']).attempt));

      expect(told).toEqual(['answered', 'answered']);
    });

    it('tells of a call that ended rate limited, whether its 429 ended it or the open circuit refused it', async () => {
      const { told, rateLimits } = observed();
      const calls = policy({ rateLimits });

      for (let call = 0; call < TEST_PROVIDER_CALL_TUNING.breakerRefusals; call += 1) await settle(calls.execute(scripted([rateLimited()]).attempt));
      const neverSent = scripted(['ok']);
      const refused = await settle(calls.execute(neverSent.attempt));

      expect(refused.error).toBeInstanceOf(ProviderRateLimitedError);
      expect(neverSent.attempt).not.toHaveBeenCalled();
      expect(told).toEqual(Array.from({ length: TEST_PROVIDER_CALL_TUNING.breakerRefusals + 1 }, () => 'refused'));
    });

    it('tells nothing of a call that failed for another reason, which says nothing of the rate limit', async () => {
      const { told, rateLimits } = observed();
      const calls = policy({ rateLimits });

      await settle(calls.execute(scripted([final()]).attempt));
      await settle(calls.execute(scripted([transient(), transient(), transient(), transient()]).attempt));

      expect(told).toEqual([]);
    });
  });
});
