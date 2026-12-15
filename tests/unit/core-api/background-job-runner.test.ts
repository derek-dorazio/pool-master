import { BackgroundJobStatus, BackgroundJobType, JobErrorType, JobTrigger, ProviderCode } from '@poolmaster/shared/domain';
import {
  BACKGROUND_JOB_LEASE_MS,
  BackgroundJobQueue,
  BackgroundJobRunner,
  DISCARD_BACKGROUND_JOB,
  PermanentBackgroundJobError,
  QueuesJobs,
  RunAgainLater,
  readBackgroundJobMaxTasks,
  readBackgroundJobPollMs,
  type BackgroundJobAnswer,
  type BackgroundJobContext,
  type BackgroundJobHandlers,
  type BackgroundJobPayload,
} from '../../../packages/core-api/src/modules/background-jobs';
import { callsLogging, fakeLogger, loggedEntries } from '../../support/fake-logger';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { registerConfiguredProviders } from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import { ProviderSettingsStore } from '../../../packages/core-api/src/modules/ingestion/provider-settings-store';
import { balldontlieTestProvider, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { inMemoryBackgroundJobs, jobHandlers, TEST_JOB_START, type InMemoryBackgroundJobs, testCurrentJobStart, providerRowsAlwaysHeld } from '../../support/in-memory-background-jobs';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { enqueueOne } from '../../support/enqueue-one';

const START = new Date('2026-11-07T12:00:00.000Z').getTime();
const MINUTE = 60_000;
/** The Provider row a job queued for POOLMASTER names. */
const PROVIDER_ID = '00000000-0000-4000-8000-0000000000b1';

type SyncPayload = BackgroundJobPayload<typeof BackgroundJobType.SYNC_EVENT_FIELD>;

/** The field sync of the `index`th event. */
function syncPayload(index = 1): SyncPayload {
  return { of: EventSyncOf.OWN_RUN, sportEventId: eventIdOf(index) };
}

function eventIdOf(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function clock() {
  let now = START;
  return {
    now: () => new Date(now),
    advance: (ms: number) => { now += ms; },
  };
}

function setup(options: {
  handler?: (payload: SyncPayload, context: BackgroundJobContext) => Promise<BackgroundJobAnswer>;
  concurrency?: number;
  failRunsOfJob?: (job: { id: string }) => Promise<number>;
  providerRowsHeld?: (providerId: string) => Promise<void>;
} = {}) {
  const time = clock();
  const jobs = inMemoryBackgroundJobs(time.now);
  const logger = fakeLogger();
  const handler = jest.fn(options.handler ?? (() => Promise.resolve({ changedCount: 0 })));
  const handlers: BackgroundJobHandlers = jobHandlers({ SYNC_EVENT_FIELD: handler });
  const failRunsOfJob = jest.fn(options.failRunsOfJob ?? (() => Promise.resolve(1)));
  const providerRowsHeld = jest.fn(options.providerRowsHeld ?? providerRowsAlwaysHeld);
  const runner = new BackgroundJobRunner({
    providerRowsHeld,
    unitOfWork: passThroughUnitOfWork,
    jobs,
    handlers,
    abandonedRuns: { failRunsOfJob },
    concurrency: options.concurrency,
    logger,
    now: time.now,
    sleep: () => Promise.resolve(),
  });
  const queue = new BackgroundJobQueue({ now: () => new Date(), jobs, currentStart: testCurrentJobStart, providerIdOf: (code) => (code === ProviderCode.POOLMASTER ? PROVIDER_ID : undefined) });
  return { time, jobs, logger, handler, failRunsOfJob, providerRowsHeld, runner, queue };
}

function only(jobs: InMemoryBackgroundJobs) {
  expect(jobs.rows).toHaveLength(1);
  return jobs.rows[0];
}

describe('background job runner (#1440)', () => {
  it('runs a due job with its type\'s handler, passing its payload, id and attempt, and marks it SUCCEEDED', async () => {
    const { jobs, handler, runner, queue, time } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    const job = only(jobs);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(syncPayload(), expect.objectContaining({ jobId: job.id, attempt: 1 }));
    expect(job).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 1, completedAt: time.now() });
    expect(job.leaseUntil).toBeUndefined();
  });

  it('lets a long handler renew its lease to a full lease from now, so no other task claims it mid-run (#1819)', async () => {
    let leaseAfterRenewal: Date | undefined;
    let renewed: boolean | undefined;
    const { jobs, runner, queue, time } = setup({
      handler: async (_payload, context) => {
        time.advance(4 * MINUTE);
        renewed = await context.renewLease();
        leaseAfterRenewal = jobs.rows[0].leaseUntil;
        return { changedCount: 0 };
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(renewed).toBe(true);
    expect(leaseAfterRenewal).toEqual(new Date(START + 4 * MINUTE + BACKGROUND_JOB_LEASE_MS));
  });

  it('answers false to a renewal once another task has claimed the job, and writes no lease', async () => {
    let renewed: boolean | undefined;
    let leaseBefore: Date | undefined;
    let leaseAfter: Date | undefined;
    const { jobs, runner, queue, time } = setup({
      handler: async (_payload, context) => {
        jobs.rows[0].attempts += 1;
        leaseBefore = jobs.rows[0].leaseUntil;
        time.advance(MINUTE);
        renewed = await context.renewLease();
        leaseAfter = jobs.rows[0].leaseUntil;
        return { changedCount: 0 };
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(renewed).toBe(false);
    expect(leaseAfter).toEqual(leaseBefore);
  });

  it('keeps what a handler reports it did on the SUCCEEDED job, its changed rows and its result, for Activity to show (#1819, #1861)', async () => {
    const { jobs, runner, queue } = setup({ handler: () => Promise.resolve({ changedCount: 3, result: { created: 2, updated: 1 } }) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 3, result: { created: 2, updated: 1 } });
    expect(only(jobs).errorType).toBeUndefined();
  });

  it('keeps no result on a job whose handler reports nothing', async () => {
    const { jobs, runner, queue } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs).result).toBeUndefined();
  });

  it('deletes the job whose handler answers there is nothing to keep, leaving no row for Activity (#1865)', async () => {
    const { jobs, runner, queue, logger } = setup({ handler: () => Promise.resolve(DISCARD_BACKGROUND_JOB) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(jobs.rows).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.discarded' }), expect.any(String));
  });

  describe('a handler that answers the jobs its run queues (#3152)', () => {
    const NEXT_RUN = new Date(START + 30 * MINUTE);
    /** The run's own next run, under a key, and one job of another event. */
    const answered = (queue: BackgroundJobQueue) => [
      queue.request(BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(1), { runAt: NEXT_RUN, dedupeKey: 'next-run' }),
      queue.request(BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(2), { runAt: NEXT_RUN, dedupeKey: 'other-event' }),
    ];
    const queuedByTheRun = (jobs: InMemoryBackgroundJobs) => jobs.rows.filter((row) => row.status === BackgroundJobStatus.QUEUED).map((row) => ({ payload: row.payload, runAt: row.runAt, dedupeKey: row.dedupeKey, trigger: row.trigger }));

    it('queues the jobs with the outcome, each started by the job, and tells the answer how many were written', async () => {
      const ends: number[] = [];
      const { jobs, runner, queue } = setup({ handler: async () => new QueuesJobs(answered(queue), (queued) => { ends.push(queued); return { changedCount: queued }; }) });
      await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(), { start: TEST_JOB_START });

      await runner.drain();

      expect(ends).toEqual([2]);
      expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 2 });
      expect(queuedByTheRun(jobs)).toEqual([
        { payload: syncPayload(1), runAt: NEXT_RUN, dedupeKey: 'next-run', trigger: JobTrigger.SYSTEM },
        { payload: syncPayload(2), runAt: NEXT_RUN, dedupeKey: 'other-event', trigger: JobTrigger.SYSTEM },
      ]);
    });

    it('queues its next run once when the job runs twice: the key the first run\'s next run holds writes no second', async () => {
      const ends: number[] = [];
      const { jobs, runner, queue } = setup({ handler: async () => new QueuesJobs(answered(queue).slice(0, 1), (queued) => { ends.push(queued); return queued === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: queued }; }) });
      await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
      await runner.drain();
      await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

      await runner.drain();

      expect(ends).toEqual([1, 0]);
      expect(queuedByTheRun(jobs)).toHaveLength(1);
      // The second run kept nothing, so its row is gone: the first run's row and its next run remain.
      expect(jobs.rows.map((row) => row.status)).toEqual([BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.QUEUED]);
    });

    it('queues the jobs of a run that waits or leaves no row, as it does for one that succeeds', async () => {
      const waiting = setup({ handler: async () => new QueuesJobs(answered(waiting.queue).slice(1), () => new RunAgainLater(NEXT_RUN, 'not done yet')) });
      const discarding = setup({ handler: async () => new QueuesJobs(answered(discarding.queue).slice(1), () => DISCARD_BACKGROUND_JOB) });
      await enqueueOne(waiting.queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
      await enqueueOne(discarding.queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

      await waiting.runner.drain();
      await discarding.runner.drain();

      expect(waiting.jobs.rows.map((row) => [row.status, row.runAt, row.dedupeKey])).toEqual([
        [BackgroundJobStatus.QUEUED, NEXT_RUN, undefined],
        [BackgroundJobStatus.QUEUED, NEXT_RUN, 'other-event'],
      ]);
      expect(discarding.jobs.rows.map((row) => row.dedupeKey)).toEqual(['other-event']);
    });

    it('calls the queue for nothing when the answer carries no job', async () => {
      const { jobs, runner, queue } = setup({ handler: async () => new QueuesJobs([], (queued) => ({ changedCount: queued })) });
      const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
      await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
      enqueueAll.mockClear();

      await runner.drain();

      expect(enqueueAll).not.toHaveBeenCalled();
      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0 });
    });

    it('queues nothing when the handler throws after building its jobs', async () => {
      const { jobs, runner, queue } = setup({ handler: async () => { answered(queue); throw new Error('the read failed'); } });
      await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

      await runner.drain();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, lastError: 'the read failed' });
    });
  });

  it('deletes nothing for a discarding try that outran its lease and was claimed again, so the newer attempt\'s row stands', async () => {
    const { jobs, runner, queue, time, logger } = setup({
      handler: async (_payload, context) => {
        if (context.attempt !== 1) return { changedCount: 0 };
        time.advance(BACKGROUND_JOB_LEASE_MS);
        const [reclaimed] = await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + BACKGROUND_JOB_LEASE_MS) });
        await jobs.markSucceeded(reclaimed, time.now(), { changedCount: 0 });
        return DISCARD_BACKGROUND_JOB;
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records the kind of a failure its error carries, a provider\'s 429 as RATE_LIMITED (#1861)', async () => {
    const rateLimited = Object.assign(new Error('BALLDONTLIE answered 429'), { jobErrorType: JobErrorType.RATE_LIMITED });
    const { jobs, runner, queue } = setup({ handler: () => Promise.reject(rateLimited) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, errorType: JobErrorType.RATE_LIMITED });
    expect(only(jobs).changedCount).toBeUndefined();
  });

  it('records a hold a handler reports, a release check that failed, as CHECK_FAILED on the SUCCEEDED job (#1861)', async () => {
    const { jobs, runner, queue } = setup({ handler: () => Promise.resolve({ changedCount: 0, heldBack: JobErrorType.CHECK_FAILED }) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0, errorType: JobErrorType.CHECK_FAILED });
  });

  it('hands the handler its job\'s trigger, and records SYSTEM on every job the handler queues in turn (#1861)', async () => {
    let queueFollowUp: (() => Promise<unknown>) | undefined;
    const { jobs, runner, queue, handler } = setup({
      handler: async () => {
        const next = queueFollowUp;
        queueFollowUp = undefined;
        await next?.();
        return { changedCount: 0 };
      },
    });
    queueFollowUp = () => enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(2));
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload(1), start: { trigger: JobTrigger.WEBHOOK } }]);

    await runner.drain();

    expect(handler.mock.calls.map(([, context]) => context.trigger)).toEqual([JobTrigger.WEBHOOK, JobTrigger.SYSTEM]);
    expect(jobs.rows.map((row) => row.trigger)).toEqual([JobTrigger.WEBHOOK, JobTrigger.SYSTEM]);
  });

  it('marks a job whose handler throws a permanent failure FAILED on that try, without retrying it, and logs an error (#1819)', async () => {
    const { jobs, runner, queue, logger, handler } = setup({ handler: () => Promise.reject(new PermanentBackgroundJobError('PROVIDER_LEAGUE_REFUSED: not in the plan')) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1 });
    expect(only(jobs).lastError).toContain('PROVIDER_LEAGUE_REFUSED');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.failed' }), expect.any(String));
  });

  it('queues a job a provider\'s rate limit turned away again for the time the provider will answer, without counting the try', async () => {
    let calls = 0;
    let now = () => new Date(START);
    const { jobs, runner, queue, logger, handler, time } = setup({
      handler: () => {
        calls += 1;
        if (calls <= 5) {
          const deferUntil = new Date(now().getTime() + 2 * MINUTE);
          return Promise.reject(new Error('feed failed', { cause: new ProviderRateLimitedError('test-provider', deferUntil, 'its circuit is open') }));
        }
        return Promise.resolve({ changedCount: 1 });
      },
    });
    now = time.now;
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: new Date(START + 2 * MINUTE), attempts: 0, errorType: JobErrorType.RATE_LIMITED });
    expect(only(jobs).lastError).toContain('test-provider is rate limiting PoolMaster');
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.deferred' }), expect.any(String));

    // Turned away more times than the job's attempts allow, it still runs once the provider answers.
    for (let turn = 0; turn < 4; turn += 1) {
      time.advance(2 * MINUTE);
      await runner.drain();
      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0 });
    }
    time.advance(2 * MINUTE);
    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(6);
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 1 });
    expect(handler).toHaveBeenLastCalledWith(syncPayload(), expect.objectContaining({ attempt: 1 }));
  });

  it('queues a job that answers it is not done yet again for the time it names, with no error, logged at INFO, and never fails it for waiting', async () => {
    let looks = 0;
    let now = () => new Date(START);
    const { jobs, runner, queue, logger, handler, time } = setup({
      handler: () => {
        looks += 1;
        if (looks <= 5) return Promise.resolve(new RunAgainLater(new Date(now().getTime() + 10 * MINUTE), 'contests not settled yet'));
        return Promise.resolve({ changedCount: 1 });
      },
    });
    now = time.now;
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: new Date(START + 10 * MINUTE), attempts: 0 });
    expect(only(jobs).lastError).toBeUndefined();
    expect(only(jobs).errorType).toBeUndefined();
    const waitingData: unknown = expect.objectContaining({ runAgainAt: new Date(START + 10 * MINUTE).toISOString(), reason: 'contests not settled yet' });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'backgroundJobs.waiting', data: waitingData }),
      expect.any(String),
    );
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();

    // Waiting more times than the job's attempts allow, it still runs once what it waits on is done.
    for (let turn = 0; turn < 4; turn += 1) {
      time.advance(10 * MINUTE);
      await runner.drain();
      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0 });
    }
    time.advance(10 * MINUTE);
    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(6);
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 1, changedCount: 1 });
  });

  it('records no wait, and warns, when another task claimed a waiting job again before this one could queue it for later', async () => {
    const { jobs, runner, queue, logger } = setup({
      handler: () => {
        jobs.rows[0].attempts += 1;
        return Promise.resolve(new RunAgainLater(new Date(START + MINUTE), 'not yet'));
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
    expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.waiting' }), expect.any(String));
  });

  it('fails a permanent failure for good even when its cause was a rate limit, so a refused league is never deferred forever', async () => {
    const cause = new ProviderRateLimitedError('test-provider', new Date(START + MINUTE), 'still 429 after every retry');
    const { jobs, runner, queue } = setup({ handler: () => Promise.reject(new PermanentBackgroundJobError('gone', { cause })) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1 });
  });

  it('records nothing from a deferred try that outran its lease and was claimed again', async () => {
    const { jobs, runner, queue, logger } = setup({
      handler: () => {
        jobs.rows[0].attempts += 1;
        return Promise.reject(new ProviderRateLimitedError('test-provider', new Date(START + MINUTE), 'its circuit is open'));
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('leaves a job queued for later untouched until its run time comes', async () => {
    const { jobs, handler, runner, queue, time } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(), { dedupeKey: null, runAt: new Date(START + 5 * MINUTE) });

    await runner.drain();
    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs).status).toBe(BackgroundJobStatus.QUEUED);

    time.advance(5 * MINUTE);
    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(only(jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });

  it('retries a failing job 1, 5 and 30 minutes later, then marks it FAILED with the error and logs an error', async () => {
    const { jobs, handler, runner, queue, time, logger } = setup({
      handler: () => Promise.reject(new Error('provider timed out')),
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    for (const delay of [MINUTE, 5 * MINUTE, 30 * MINUTE]) {
      const failedAt = time.now().getTime();
      await runner.drain();
      expect(only(jobs)).toMatchObject({
        status: BackgroundJobStatus.QUEUED,
        runAt: new Date(failedAt + delay),
        lastError: 'provider timed out',
        errorType: JobErrorType.OTHER,
      });
      // Not due again until the delay has passed.
      time.advance(delay - 1);
      await runner.drain();
      expect(only(jobs).status).toBe(BackgroundJobStatus.QUEUED);
      time.advance(1);
    }
    expect(logger.warn).toHaveBeenCalledTimes(3);
    expect(logger.error).not.toHaveBeenCalled();

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(4);
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 4, lastError: 'provider timed out', errorType: JobErrorType.OTHER, completedAt: time.now() });
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.failed' }), expect.any(String));
    expect(logger.error.mock.calls[0][0]).toMatchObject({ data: { type: 'SYNC_EVENT_FIELD', attempt: 4 } });
    // FAILED is final: later passes never run it again.
    time.advance(60 * MINUTE);
    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it('marks a job whose stored payload fails its schema FAILED at once, without running the handler or retrying it', async () => {
    const { jobs, handler, runner, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { sportEventId: 'not-a-uuid' }, start: TEST_JOB_START }]);

    await runner.drain();

    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs).status).toBe(BackgroundJobStatus.FAILED);
    expect(only(jobs).lastError).toMatch(/^Invalid payload: /);
    expect(only(jobs).errorType).toBe(JobErrorType.BAD_DATA);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.invalidPayload' }), expect.any(String));
  });

  it('runs again a job left RUNNING by a stopped task once its lease ends, and not before', async () => {
    const { jobs, handler, runner, time } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload(), start: TEST_JOB_START }]);
    // Another task claimed it and stopped mid-run.
    await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(START + BACKGROUND_JOB_LEASE_MS) });

    time.advance(BACKGROUND_JOB_LEASE_MS - 1);
    await runner.drain();
    expect(handler).not.toHaveBeenCalled();

    time.advance(1);
    await runner.drain();
    expect(handler).toHaveBeenCalledWith(syncPayload(), expect.objectContaining({ attempt: 2 }));
    expect(only(jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });

  it('records nothing from a try that outran its lease and was claimed again, so the newer attempt\'s outcome stands', async () => {
    const { jobs, runner, queue, time, logger } = setup({
      handler: async (_payload, context) => {
        if (context.attempt !== 1) return { changedCount: 0 };
        // The first try runs past its lease; another task claims the job and finishes it meanwhile.
        time.advance(BACKGROUND_JOB_LEASE_MS);
        const [reclaimed] = await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + BACKGROUND_JOB_LEASE_MS) });
        await jobs.markSucceeded(reclaimed, time.now(), { changedCount: 0 });
        throw new Error('first try failed late');
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 2 });
    expect(only(jobs).lastError).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('gives up with an error log on a job whose leases lapsed on every try, without running it a fifth time', async () => {
    const { jobs, handler, runner, time, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload(), start: TEST_JOB_START }]);
    for (let lapsed = 0; lapsed < 4; lapsed++) {
      await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + BACKGROUND_JOB_LEASE_MS) });
      time.advance(BACKGROUND_JOB_LEASE_MS);
    }

    await runner.drain();

    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 5, lastError: 'Gave up: every lease on this job lapsed', errorType: JobErrorType.TIMEOUT });
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.abandoned' }), expect.any(String));
  });

  /** The data of the error the runner logged with `action`, or undefined when it logged none. */
  function loggedErrorData(context: ReturnType<typeof setup>, action: string): unknown {
    return loggedEntries(context.logger.error).find((entry) => entry.action === action)?.data;
  }

  /** Queues a job of `type` and lets its lease lapse on every try, so the next drain gives up on it. */
  async function lapseEveryLease(context: ReturnType<typeof setup>, type: BackgroundJobType = BackgroundJobType.SYNC_EVENT_FIELD): Promise<string> {
    const { jobs, time } = context;
    await jobs.enqueueAll([{ type, payload: syncPayload(), start: TEST_JOB_START }]);
    for (let lapsed = 0; lapsed < 4; lapsed++) {
      await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + BACKGROUND_JOB_LEASE_MS) });
      time.advance(BACKGROUND_JOB_LEASE_MS);
    }
    return only(jobs).id;
  }

  it('fails the sync runs a job of a run-recording type left in progress when it gives up on the job, and logs how many', async () => {
    const context = setup({ failRunsOfJob: () => Promise.resolve(1) });
    const jobId = await lapseEveryLease(context);

    await context.runner.drain();

    expect(context.failRunsOfJob).toHaveBeenCalledTimes(1);
    expect(context.failRunsOfJob.mock.calls[0]?.[0].id).toBe(jobId);
    expect(only(context.jobs).status).toBe(BackgroundJobStatus.FAILED);
    expect(loggedErrorData(context, 'backgroundJobs.abandoned')).toMatchObject({ jobId, interruptedRunsFailed: 1 });
  });

  it('touches no sync runs when it gives up on a job whose type records none', async () => {
    const context = setup();
    await lapseEveryLease(context, BackgroundJobType.SETTLE_CONTEST);

    await context.runner.drain();

    expect(only(context.jobs).status).toBe(BackgroundJobStatus.FAILED);
    expect(context.failRunsOfJob).not.toHaveBeenCalled();
  });

  it('still leaves a given-up job FAILED, and logs the error, when failing its sync runs throws', async () => {
    const context = setup({ failRunsOfJob: () => Promise.reject(new Error('database went away')) });
    const jobId = await lapseEveryLease(context);

    await context.runner.drain();

    expect(only(context.jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, errorType: JobErrorType.TIMEOUT });
    expect(loggedErrorData(context, 'backgroundJobs.abandonedRunsFailed')).toMatchObject({ jobId, error: 'database went away' });
  });

  it('touches no sync runs when another task claimed a lapsed job again before this one could give up on it', async () => {
    const context = setup();
    await lapseEveryLease(context);
    jest.spyOn(context.jobs, 'markFailed').mockResolvedValueOnce(false);

    await context.runner.drain();

    expect(context.failRunsOfJob).not.toHaveBeenCalled();
  });

  it('claims no more jobs at a time than its concurrency, and still runs every due job in one drain', async () => {
    let running = 0;
    let mostAtOnce = 0;
    const { jobs, handler, runner, queue } = setup({
      concurrency: 2,
      handler: async () => {
        running++;
        mostAtOnce = Math.max(mostAtOnce, running);
        await Promise.resolve();
        running--;
        return { changedCount: 0 };
      },
    });
    for (let index = 1; index <= 5; index++) {
      await jobs.enqueueAll([queue.request(BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(index), { dedupeKey: null })]);
    }

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(5);
    expect(mostAtOnce).toBe(2);
    expect(jobs.claimLimits.every((limit) => limit >= 1 && limit <= 2)).toBe(true);
    expect(jobs.rows.every((row) => row.status === BackgroundJobStatus.SUCCEEDED)).toBe(true);
  });

  it('keeps running short jobs in the free slot while one slow job holds the other, instead of waiting for it (#1447)', async () => {
    let releaseSlow: (() => void) | undefined;
    const finished: string[] = [];
    const { jobs, runner, queue } = setup({
      concurrency: 2,
      handler: async (payload) => {
        if (payload.sportEventId === eventIdOf(1)) {
          await new Promise<void>((resolve) => { releaseSlow = resolve; });
        }
        finished.push(payload.sportEventId);
        return { changedCount: 0 };
      },
    });
    for (let index = 1; index <= 4; index++) {
      await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(index));
    }

    const draining = runner.drain();
    for (let turn = 0; turn < 20 && finished.length < 3; turn++) {
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    const finishedWhileSlowRan = [...finished];
    releaseSlow?.();
    await draining;

    expect(finishedWhileSlowRan).toEqual([eventIdOf(2), eventIdOf(3), eventIdOf(4)]);
    expect(finished).toEqual([eventIdOf(2), eventIdOf(3), eventIdOf(4), eventIdOf(1)]);
    expect(jobs.rows.every((row) => row.status === BackgroundJobStatus.SUCCEEDED)).toBe(true);
  });

  it('claims a job queued while a slow job runs into the free slot at once, without waiting for the slow job', async () => {
    let releaseSlow: (() => void) | undefined;
    const finished: string[] = [];
    const { runner, queue } = setup({
      concurrency: 2,
      handler: async (payload) => {
        if (payload.sportEventId === eventIdOf(1)) {
          await new Promise<void>((resolve) => { releaseSlow = resolve; });
        }
        finished.push(payload.sportEventId);
        return { changedCount: 0 };
      },
    });
    queue.wakes(runner);
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(1));
    const draining = runner.drain();
    await new Promise((resolve) => { setImmediate(resolve); });

    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(2));
    for (let turn = 0; turn < 20 && finished.length < 1; turn++) {
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    const finishedWhileSlowRan = [...finished];
    releaseSlow?.();
    await draining;

    expect(finishedWhileSlowRan).toEqual([eventIdOf(2)]);
    expect(finished).toEqual([eventIdOf(2), eventIdOf(1)]);
  });

  it('runs a job queued while a drain is running before that drain ends, rather than leaving it for the next poll', async () => {
    let queueAnother: (() => Promise<void>) | undefined;
    const { jobs, handler, runner, queue } = setup({
      handler: async () => {
        const next = queueAnother;
        queueAnother = undefined;
        await next?.();
        return { changedCount: 0 };
      },
    });
    queue.wakes(runner);
    queueAnother = async () => { await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(2)); };
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload(1), start: TEST_JOB_START }]);

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(2);
    expect(jobs.rows.map((row) => row.status)).toEqual([BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.SUCCEEDED]);
  });

  it('once stopped, claims nothing more, while the job in flight still finishes', async () => {
    let release: (() => void) | undefined;
    const { jobs, handler, runner, queue } = setup({
      concurrency: 1,
      handler: async () => {
        await new Promise<void>((resolve) => { release = resolve; });
        return { changedCount: 0 };
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(1));
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(2));

    const draining = runner.drain();
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(handler).toHaveBeenCalledTimes(1);
    const stopping = runner.stop();
    release?.();
    await Promise.all([draining, stopping]);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(jobs.rows.map((row) => row.status)).toEqual([BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.QUEUED]);
    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('never rejects a drain when a claim fails: it logs the error and the next drain runs the job', async () => {
    const { jobs, handler, runner, queue, logger } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
    jest.spyOn(jobs, 'claimDue').mockRejectedValueOnce(new Error('connection reset'));

    await expect(runner.drain()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.runner.failure' }), expect.any(String));

    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('records a failure with its cause, and a thrown value that is not an Error as text', async () => {
    const failures = [new Error('sync failed', { cause: new Error('provider timed out') }), 'rate limited'];
    const { jobs, runner, queue } = setup({ handler: async () => { throw failures.shift() as unknown; } });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(1));
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(2));

    await runner.drain();

    expect(jobs.rows.map((row) => row.lastError).sort((left, right) => String(left).localeCompare(String(right))))
      .toEqual(['rate limited', 'sync failed: provider timed out']);
  });

  it('logs a failure it cannot record and leaves the job for its lease to lapse', async () => {
    const { jobs, runner, queue, logger } = setup({ handler: () => Promise.reject(new Error('provider timed out')) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
    jobs.markRetry = () => Promise.reject(new Error('connection reset'));

    await runner.drain();

    expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'backgroundJobs.recordFailure' }),
      expect.any(String),
    );
  });

  it('stops at once, waiting on nothing, when it was never started and no drain is running', async () => {
    const { runner, handler } = setup();

    await runner.stop();
    await runner.drain();

    expect(handler).not.toHaveBeenCalled();
  });

  it('records nothing, and warns, when another task claimed a lapsed job again before this one could give up on it', async () => {
    const { jobs, runner, time, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload(), start: TEST_JOB_START }]);
    for (let lapsed = 0; lapsed < 4; lapsed++) {
      await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + BACKGROUND_JOB_LEASE_MS) });
      time.advance(BACKGROUND_JOB_LEASE_MS);
    }
    jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

    await runner.drain();

    expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records nothing, and warns, when another task claimed a job with a bad payload again before this one could fail it', async () => {
    const { jobs, handler, runner, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { sportEventId: 'not-a-uuid' }, start: TEST_JOB_START }]);
    jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

    await runner.drain();

    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records no retry, and warns, when another task claimed a failed job again before this one could queue its retry', async () => {
    const { jobs, runner, queue, logger } = setup({ handler: () => Promise.reject(new Error('provider timed out')) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
    jest.spyOn(jobs, 'markRetry').mockResolvedValueOnce(false);

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 1 });
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.retry' }), expect.any(String));
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records no final failure, and warns, when another task claimed a job on its last try again before this one could fail it', async () => {
    const { jobs, runner, queue, time, logger } = setup({ handler: () => Promise.reject(new Error('provider timed out')) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());
    for (const delay of [MINUTE, 5 * MINUTE, 30 * MINUTE]) {
      await runner.drain();
      time.advance(delay);
    }
    jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 4 });
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('starts polling once however often started, runs what is due at once, and stops polling when stopped', async () => {
    const { jobs, runner, queue, logger } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    runner.start();
    runner.start();
    await runner.stop();
    await runner.stop();

    expect(callsLogging(logger.info, 'backgroundJobs.runner.start')).toHaveLength(1);
    expect(only(jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });
});

describe('background job poll interval (#1440)', () => {
  it('is ten seconds unless BACKGROUND_JOB_POLL_MS sets a whole number of milliseconds above 0', () => {
    expect(readBackgroundJobPollMs({})).toBe(10_000);
    expect(readBackgroundJobPollMs({ BACKGROUND_JOB_POLL_MS: '' })).toBe(10_000);
    expect(readBackgroundJobPollMs({ BACKGROUND_JOB_POLL_MS: '200' })).toBe(200);
  });

  it.each(['0', '-5', '1.5', 'soon'])('refuses to start when BACKGROUND_JOB_POLL_MS is "%s"', (raw) => {
    expect(() => readBackgroundJobPollMs({ BACKGROUND_JOB_POLL_MS: raw })).toThrow(/BACKGROUND_JOB_POLL_MS must be a whole number/);
  });
});

describe('background job task pool size (league model 1c)', () => {
  it('is 1 unless BACKGROUND_JOB_MAX_TASKS sets a whole number above 0', () => {
    expect(readBackgroundJobMaxTasks({})).toBe(1);
    expect(readBackgroundJobMaxTasks({ BACKGROUND_JOB_MAX_TASKS: '' })).toBe(1);
    expect(readBackgroundJobMaxTasks({ BACKGROUND_JOB_MAX_TASKS: '3' })).toBe(3);
  });

  it.each(['0', '-1', '2.5', 'many'])('refuses to start when BACKGROUND_JOB_MAX_TASKS is "%s"', (raw) => {
    expect(() => readBackgroundJobMaxTasks({ BACKGROUND_JOB_MAX_TASKS: raw })).toThrow(/BACKGROUND_JOB_MAX_TASKS must be a whole number above 0/);
  });
});

describe('a job that names a provider (#3282)', () => {
  it('has its provider row made sure of before its handler runs, by the row\'s id', async () => {
    const order: string[] = [];
    const { runner, queue, providerRowsHeld } = setup({
      providerRowsHeld: async (providerId) => {
        await Promise.resolve();
        order.push(`rows held for ${providerId}`);
      },
      handler: () => {
        order.push('handler');
        return Promise.resolve({ changedCount: 0 });
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(), { providerCode: ProviderCode.POOLMASTER });

    await runner.drain();

    expect(order).toEqual([`rows held for ${PROVIDER_ID}`, 'handler']);
    expect(providerRowsHeld).toHaveBeenCalledTimes(1);
  });

  it('asks nothing about provider rows for a job that names no provider', async () => {
    const { runner, queue, handler, providerRowsHeld } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload());

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(providerRowsHeld).not.toHaveBeenCalled();
  });

  it('still runs the job when the rows could not be read, logging the job and the provider', async () => {
    const { jobs, runner, queue, handler, logger } = setup({ providerRowsHeld: () => Promise.reject(new Error('database away')) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(), { providerCode: ProviderCode.POOLMASTER });

    await runner.drain();

    const job = only(jobs);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(job.status).toBe(BackgroundJobStatus.SUCCEEDED);
    expect(loggedEntries(logger.error).filter((entry) => entry.action === 'backgroundJobs.providerRowsNotRead').map((entry) => entry.data)).toEqual([
      { jobId: job.id, type: BackgroundJobType.SYNC_EVENT_FIELD, attempt: 1, providerId: PROVIDER_ID },
    ]);
  });

  it('runs to success on a task that had never read its provider\'s row: the rows are read once, the provider\'s adapter is registered, and the handler finds it running', async () => {
    // Task A made an ON_LOAD provider and took a load for it; task B, which claims the job, read the rows before that.
    let rows = [balldontlieTestProvider()];
    const findAll = jest.fn(() => Promise.resolve(rows));
    const taskB = new ProviderSettingsStore({ findAll });
    await taskB.load();
    const registry = new ProviderRegistry();
    registerConfiguredProviders(registry, taskB, { findNewest: () => Promise.resolve(null) }, { POOLMASTER_ENVIRONMENT: 'development', BALLDONTLIE_API_KEY: 'a-key' });
    rows = [balldontlieTestProvider(), poolmasterTestProvider({ id: PROVIDER_ID })];
    findAll.mockClear();
    const { jobs, runner, queue } = setup({
      providerRowsHeld: (providerId) => taskB.holdingProvider(providerId),
      handler: () => {
        if (registry.byCode(ProviderCode.POOLMASTER) === null) throw new PermanentBackgroundJobError('The provider is not running here');
        return Promise.resolve({ changedCount: 1 });
      },
    });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(), { providerCode: ProviderCode.POOLMASTER });

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1 });
    expect(findAll).toHaveBeenCalledTimes(1);
  });

  it('reads no rows for a job whose provider row is held, switched on or off', async () => {
    const findAll = jest.fn(() => Promise.resolve([balldontlieTestProvider(), poolmasterTestProvider({ id: PROVIDER_ID, isEnabled: false })]));
    const store = new ProviderSettingsStore({ findAll });
    await store.load();
    findAll.mockClear();
    const { runner, queue, handler } = setup({ providerRowsHeld: (providerId) => store.holdingProvider(providerId) });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(), { providerCode: ProviderCode.POOLMASTER });

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(findAll).not.toHaveBeenCalled();
  });
});
