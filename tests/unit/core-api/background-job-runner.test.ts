import { type ItemCounts, JobSchedule, JobStartedAs, ProviderSyncStart, BackgroundJobRerunBy, BackgroundJobStatus, BackgroundJobType, JobErrorType, JobTrigger, ProviderCode } from '@poolmaster/shared/domain';
import { keptItemErrorsIn } from '../../support/kept-item-errors';
import {
  BackgroundJobQueue,
  BackgroundJobRunner,
  DISCARD_BACKGROUND_JOB,
  PermanentBackgroundJobError,
  QueuesJobs,
  RunAgainLater,
  type BackgroundJobAnswer,
  type BackgroundJobContext,
  type BackgroundJobHandlers,
  type BackgroundJobPayload,
} from '../../../packages/core-api/src/modules/background-jobs';
import { callsLogging, fakeLogger, loggedEntries } from '../../support/fake-logger';
import { syncEventBoxScoresJob } from '../../../packages/core-api/src/modules/ingestion/stats/event-box-score-sync-job';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { inMemoryBackgroundJobs, jobHandlers, TEST_JOB_START, type InMemoryBackgroundJobs, testCurrentJobStart, testJobStarts } from '../../support/in-memory-background-jobs';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { enqueueOne } from '../../support/enqueue-one';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import type { BackgroundJobOutcomeWithItems } from '@poolmaster/shared/domain';
import type { FailedJobPart, JobPart } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { testDomainEvents } from '../../support/domain-events';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';

const START = new Date('2026-11-07T12:00:00.000Z').getTime();
const MINUTE = 60_000;
/** The Provider row a job queued for POOLMASTER names. */

type SyncPayload = BackgroundJobPayload<typeof BackgroundJobType.RELEASE_SPORT_EVENT>;

/**
 * The release of the `index`th event: a job of a type the queue runs again after a failed try
 * (`rerunBy` QUEUE), so the suite's retry cases are that type's own.
 */
function syncPayload(index = 1): SyncPayload {
  return { sportEventId: eventIdOf(index) };
}

type LeagueEventsPayload = BackgroundJobPayload<typeof BackgroundJobType.SYNC_LEAGUE_EVENTS>;

/** A league's events sync: the job type with items, run in parts, that the queue tries again after a failed try. */
function leagueEventsPayload(): LeagueEventsPayload {
  return { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: eventIdOf(99) };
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
} = {}) {
  const time = clock();
  const jobs = inMemoryBackgroundJobs(time.now);
  const logger = fakeLogger();
  const handler = jest.fn(options.handler ?? (() => Promise.resolve({ changedCount: 0 })));
  const handlers: BackgroundJobHandlers = jobHandlers({ RELEASE_SPORT_EVENT: handler });
  const failRunsOfJob = jest.fn(options.failRunsOfJob ?? (() => Promise.resolve(1)));
  const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: { ...TEST_JOB_RUNNER_TUNING, ...(options.concurrency !== undefined && { concurrency: options.concurrency }) }, starts: testJobStarts,
    unitOfWork: passThroughUnitOfWork,
    jobs,
    handlers,
    abandonedRuns: { failRunsOfJob },
    logger,
    now: time.now,
    sleep: () => Promise.resolve(),
  });
  // A handler's jobs record what its runner's scope says; the jobs a test lays down record TEST_JOB_START.
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
  const seed = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START });
  return { time, jobs, logger, handler, failRunsOfJob, runner, queue, seed };
}

function only(jobs: InMemoryBackgroundJobs) {
  expect(jobs.rows).toHaveLength(1);
  return jobs.rows[0];
}

describe('background job runner (#1440)', () => {
  it('runs a due job with its type\'s handler, passing its payload, id and attempt, and marks it SUCCEEDED', async () => {
    const { jobs, handler, runner, time, seed } = setup();
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    const job = only(jobs);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(syncPayload(), expect.objectContaining({ jobId: job.id, attempt: 1 }));
    expect(job).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 1, completedAt: time.now() });
    expect(job.leaseUntil).toBeUndefined();
  });

  it('runs a fetch-then-write job\'s fetch with its payload and context, then the write it answers, and keeps what the write reports', async () => {
    const time = clock();
    const jobs = inMemoryBackgroundJobs(time.now);
    const steps: string[] = [];
    const fetch = jest.fn((payload: SyncPayload, context: BackgroundJobContext) => {
      steps.push(`fetch ${payload.sportEventId} try ${String(context.attempt)}`);
      return Promise.resolve(() => { steps.push('write'); return Promise.resolve({ changedCount: 3 }); });
    });
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ RELEASE_SPORT_EVENT: { fetch } }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, sleep: () => Promise.resolve() });
    await enqueueOne(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START }), BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(steps).toEqual([`fetch ${eventIdOf(1)} try 1`, 'write']);
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 3 });
  });

  it('queues a fetch-then-write job again when its fetch throws, without running a write', async () => {
    const time = clock();
    const jobs = inMemoryBackgroundJobs(time.now);
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ RELEASE_SPORT_EVENT: { fetch: () => Promise.reject(new Error('the provider is down')) } }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, sleep: () => Promise.resolve() });
    await enqueueOne(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START }), BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, lastError: expect.stringContaining('the provider is down') as unknown });
  });

  it('stops a job in parts between two parts once another task has claimed it, running no later part and no closing write', async () => {
    const time = clock();
    const jobs = inMemoryBackgroundJobs(time.now);
    const steps: string[] = [];
    const logger = fakeLogger();
    const parts = () => Promise.resolve({
      parts: [
        { name: 'one', write: () => { steps.push('one'); jobs.rows[0].attempts += 1; return Promise.resolve(); } },
        { name: 'two', write: () => { steps.push('two'); return Promise.resolve(); } },
      ],
      close: () => { steps.push('close'); return Promise.resolve({ changedCount: 0 }); },
    });
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ SYNC_LEAGUE_EVENTS: { parts } }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, logger });
    await enqueueOne(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START }), BackgroundJobType.SYNC_LEAGUE_EVENTS, leagueEventsPayload());

    await runner.drain();

    expect(steps).toEqual(['one']);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('lets a long handler renew its lease to a full lease from now, so no other task claims it mid-run (#1819)', async () => {
    let leaseAfterRenewal: Date | undefined;
    let renewed: boolean | undefined;
    const { jobs, runner, time, seed } = setup({
      handler: async (_payload, context) => {
        time.advance(4 * MINUTE);
        renewed = await context.renewLease();
        leaseAfterRenewal = jobs.rows[0].leaseUntil;
        return { changedCount: 0 };
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(renewed).toBe(true);
    expect(leaseAfterRenewal).toEqual(new Date(START + 4 * MINUTE + TEST_JOB_RUNNER_TUNING.leaseMs));
  });

  it('answers false to a renewal once another task has claimed the job, and writes no lease', async () => {
    let renewed: boolean | undefined;
    let leaseBefore: Date | undefined;
    let leaseAfter: Date | undefined;
    const { jobs, runner, time, seed } = setup({
      handler: async (_payload, context) => {
        jobs.rows[0].attempts += 1;
        leaseBefore = jobs.rows[0].leaseUntil;
        time.advance(MINUTE);
        renewed = await context.renewLease();
        leaseAfter = jobs.rows[0].leaseUntil;
        return { changedCount: 0 };
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(renewed).toBe(false);
    expect(leaseAfter).toEqual(leaseBefore);
  });

  it('keeps what a handler reports it did on the SUCCEEDED job, its changed rows and its result, for Activity to show (#1819, #1861)', async () => {
    const { jobs, runner, seed } = setup({ handler: () => Promise.resolve({ changedCount: 3, result: { created: 2, updated: 1 } }) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 3, result: { created: 2, updated: 1 } });
    expect(only(jobs).errorType).toBeUndefined();
  });

  it('keeps no result on a job whose handler reports nothing', async () => {
    const { jobs, runner, seed } = setup();
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs).result).toBeUndefined();
  });

  it('deletes the job whose handler answers there is nothing to keep, leaving no row for Activity (#1865)', async () => {
    const { jobs, runner, logger, seed } = setup({ handler: () => Promise.resolve(DISCARD_BACKGROUND_JOB) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(jobs.rows).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.discarded' }), expect.any(String));
  });

  describe('a handler that answers the jobs its run queues (#3152)', () => {
    const NEXT_RUN = new Date(START + 30 * MINUTE);
    /** The run's own next run, under a key, and one job of another event. */
    const answered = (queue: BackgroundJobQueue) => [
      queue.request(BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(1), { runAt: NEXT_RUN, dedupeKey: 'next-run' }),
      queue.request(BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(2), { runAt: NEXT_RUN, dedupeKey: 'other-event' }),
    ];
    const queuedByTheRun = (jobs: InMemoryBackgroundJobs) => jobs.rows.filter((row) => row.status === BackgroundJobStatus.QUEUED).map((row) => ({ payload: row.payload, runAt: row.runAt, dedupeKey: row.dedupeKey, trigger: row.trigger }));

    it('queues the jobs with the outcome, each started by the job, and tells the answer how many were written', async () => {
      const ends: number[] = [];
      const { jobs, runner, seed, queue } = setup({ handler: async () => new QueuesJobs(answered(queue), (queued) => { ends.push(queued); return { changedCount: queued }; }) });
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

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
      const { jobs, runner, seed, queue } = setup({ handler: async () => new QueuesJobs(answered(queue).slice(0, 1), (queued) => { ends.push(queued); return queued === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: queued }; }) });
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
      await runner.drain();
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

      await runner.drain();

      expect(ends).toEqual([1, 0]);
      expect(queuedByTheRun(jobs)).toHaveLength(1);
      // The second run kept nothing, so its row is gone: the first run's row and its next run remain.
      expect(jobs.rows.map((row) => row.status)).toEqual([BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.QUEUED]);
    });

    it('queues the jobs of a run that waits or leaves no row, as it does for one that succeeds', async () => {
      const waiting = setup({ handler: async () => new QueuesJobs(answered(waiting.queue).slice(1), () => new RunAgainLater(NEXT_RUN, 'not done yet')) });
      const discarding = setup({ handler: async () => new QueuesJobs(answered(discarding.queue).slice(1), () => DISCARD_BACKGROUND_JOB) });
      await enqueueOne(waiting.seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
      await enqueueOne(discarding.seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

      await waiting.runner.drain();
      await discarding.runner.drain();

      expect(waiting.jobs.rows.map((row) => [row.status, row.runAt, row.dedupeKey])).toEqual([
        [BackgroundJobStatus.QUEUED, NEXT_RUN, undefined],
        [BackgroundJobStatus.QUEUED, NEXT_RUN, 'other-event'],
      ]);
      expect(discarding.jobs.rows.map((row) => row.dedupeKey)).toEqual(['other-event']);
    });

    it('calls the queue for nothing when the answer carries no job', async () => {
      const { jobs, runner, seed } = setup({ handler: async () => new QueuesJobs([], (queued) => ({ changedCount: queued })) });
      const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
      enqueueAll.mockClear();

      await runner.drain();

      expect(enqueueAll).not.toHaveBeenCalled();
      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0 });
    });

    it('stores the follow-up a schedule\'s job raises as a follow-up, not as a run of the schedule: nothing is inherited from the job that raised it', async () => {
      const created = { type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId: eventIdOf(5), sportLeagueSeasonId: eventIdOf(6), syncStart: ProviderSyncStart.SCHEDULED } as const;
      const { jobs, runner, queue } = setup({ handler: async () => new QueuesJobs((await testDomainEvents({ queue }).collect(created)).jobs, (queued) => ({ changedCount: queued })) });
      await enqueueOne(scheduleDoorOf(queue, JobSchedule.SPORT_EVENT_AUTO_RELEASE), BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

      await runner.drain();

      expect(jobs.rows.map((row) => [row.type, row.trigger, row.startedAs])).toEqual([
        [BackgroundJobType.RELEASE_SPORT_EVENT, JobTrigger.SCHEDULE, JobStartedAs.SCHEDULE_RUN],
        [BackgroundJobType.SYNC_LEAGUE_EVENTS, JobTrigger.SYSTEM, JobStartedAs.FOLLOW_UP],
      ]);
    });

    it('queues nothing when the handler throws after building its jobs', async () => {
      const { jobs, runner, seed, queue } = setup({ handler: async () => { answered(queue); throw new Error('the read failed'); } });
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

      await runner.drain();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, lastError: 'the read failed' });
    });
  });

  it('deletes nothing for a discarding try that outran its lease and was claimed again, so the newer attempt\'s row stands', async () => {
    const { jobs, runner, time, logger, seed } = setup({
      handler: async (_payload, context) => {
        if (context.attempt !== 1) return { changedCount: 0 };
        time.advance(TEST_JOB_RUNNER_TUNING.leaseMs);
        const [reclaimed] = await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + TEST_JOB_RUNNER_TUNING.leaseMs) });
        await jobs.markSucceeded(reclaimed, time.now(), { changedCount: 0 });
        return DISCARD_BACKGROUND_JOB;
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records the kind of a failure its error carries, a provider\'s 429 as RATE_LIMITED (#1861)', async () => {
    const rateLimited = Object.assign(new Error('BALLDONTLIE answered 429'), { jobErrorType: JobErrorType.RATE_LIMITED });
    const { jobs, runner, seed } = setup({ handler: () => Promise.reject(rateLimited) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, errorType: JobErrorType.RATE_LIMITED });
    expect(only(jobs).changedCount).toBeUndefined();
  });

  it('records a hold a handler reports, a release check that failed, as CHECK_FAILED on the SUCCEEDED job (#1861)', async () => {
    const { jobs, runner, seed } = setup({ handler: () => Promise.resolve({ changedCount: 0, heldBack: JobErrorType.CHECK_FAILED }) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0, errorType: JobErrorType.CHECK_FAILED });
  });

  it('hands the handler its job\'s trigger, and records SYSTEM on every job the handler queues in turn (#1861)', async () => {
    let queueFollowUp: (() => Promise<unknown>) | undefined;
    const { jobs, runner, handler, queue } = setup({
      handler: async () => {
        const next = queueFollowUp;
        queueFollowUp = undefined;
        await next?.();
        return { changedCount: 0 };
      },
    });
    queueFollowUp = () => enqueueOne(queue, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(2));
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(1), start: { trigger: JobTrigger.WEBHOOK }, startedAs: JobStartedAs.FOLLOW_UP }]);

    await runner.drain();

    expect(handler.mock.calls.map(([, context]) => context.trigger)).toEqual([JobTrigger.WEBHOOK, JobTrigger.SYSTEM]);
    expect(jobs.rows.map((row) => row.trigger)).toEqual([JobTrigger.WEBHOOK, JobTrigger.SYSTEM]);
  });

  it('marks a job whose handler throws a permanent failure FAILED on that try, without retrying it, and logs an error (#1819)', async () => {
    const { jobs, runner, logger, handler, seed } = setup({ handler: () => Promise.reject(new PermanentBackgroundJobError('PROVIDER_LEAGUE_REFUSED: not in the plan')) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1 });
    expect(only(jobs).lastError).toContain('PROVIDER_LEAGUE_REFUSED');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.failed' }), expect.any(String));
  });

  it('queues a job a provider\'s rate limit turned away again for the time the provider will answer, without counting the try', async () => {
    let calls = 0;
    let now = () => new Date(START);
    const { jobs, runner, logger, handler, time, seed } = setup({
      handler: () => {
        calls += 1;
        if (calls <= 5) {
          const deferUntil = new Date(now().getTime() + 2 * MINUTE);
          return Promise.reject(new Error('feed failed', { cause: new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, deferUntil, 'its circuit is open') }));
        }
        return Promise.resolve({ changedCount: 1 });
      },
    });
    now = time.now;
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: new Date(START + 2 * MINUTE), attempts: 0, errorType: JobErrorType.RATE_LIMITED });
    expect(only(jobs).lastError).toContain('BALLDONTLIE is rate limiting PoolMaster');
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
    const { jobs, runner, logger, handler, time, seed } = setup({
      handler: () => {
        looks += 1;
        if (looks <= 5) return Promise.resolve(new RunAgainLater(new Date(now().getTime() + 10 * MINUTE), 'contests not settled yet'));
        return Promise.resolve({ changedCount: 1 });
      },
    });
    now = time.now;
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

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
    const { jobs, runner, logger, seed } = setup({
      handler: () => {
        jobs.rows[0].attempts += 1;
        return Promise.resolve(new RunAgainLater(new Date(START + MINUTE), 'not yet'));
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
    expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.waiting' }), expect.any(String));
  });

  it('fails a permanent failure for good even when its cause was a rate limit, so a refused league is never deferred forever', async () => {
    const cause = new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(START + MINUTE), 'still 429 after every retry');
    const { jobs, runner, seed } = setup({ handler: () => Promise.reject(new PermanentBackgroundJobError('gone', { cause })) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1 });
  });

  it('records nothing from a deferred try that outran its lease and was claimed again', async () => {
    const { jobs, runner, logger, seed } = setup({
      handler: () => {
        jobs.rows[0].attempts += 1;
        return Promise.reject(new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(START + MINUTE), 'its circuit is open'));
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('leaves a job queued for later untouched until its run time comes', async () => {
    const { jobs, handler, runner, time, seed } = setup();
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(), { dedupeKey: null, runAt: new Date(START + 5 * MINUTE) });

    await runner.drain();
    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs).status).toBe(BackgroundJobStatus.QUEUED);

    time.advance(5 * MINUTE);
    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(only(jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });

  it('retries a failing job 1, 5 and 30 minutes later, then marks it FAILED with the error and logs an error', async () => {
    const { jobs, handler, runner, time, logger, seed } = setup({
      handler: () => Promise.reject(new Error('provider timed out')),
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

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
    expect(logger.error.mock.calls[0][0]).toMatchObject({ data: { type: 'RELEASE_SPORT_EVENT', attempt: 4 } });
    // FAILED is final: later passes never run it again.
    time.advance(60 * MINUTE);
    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it('marks a job whose stored payload fails its schema FAILED at once, without running the handler or retrying it', async () => {
    const { jobs, handler, runner, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: { sportEventId: '' }, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);

    await runner.drain();

    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs).status).toBe(BackgroundJobStatus.FAILED);
    expect(only(jobs).lastError).toMatch(/^Invalid payload: /);
    expect(only(jobs).errorType).toBe(JobErrorType.BAD_DATA);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.invalidPayload' }), expect.any(String));
  });

  it('runs again a job left RUNNING by a stopped task once its lease ends, and not before', async () => {
    const { jobs, handler, runner, time } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
    // Another task claimed it and stopped mid-run.
    await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });

    time.advance(TEST_JOB_RUNNER_TUNING.leaseMs - 1);
    await runner.drain();
    expect(handler).not.toHaveBeenCalled();

    time.advance(1);
    await runner.drain();
    expect(handler).toHaveBeenCalledWith(syncPayload(), expect.objectContaining({ attempt: 2 }));
    expect(only(jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });

  it('records nothing from a try that outran its lease and was claimed again, so the newer attempt\'s outcome stands', async () => {
    const { jobs, runner, time, logger, seed } = setup({
      handler: async (_payload, context) => {
        if (context.attempt !== 1) return { changedCount: 0 };
        // The first try runs past its lease; another task claims the job and finishes it meanwhile.
        time.advance(TEST_JOB_RUNNER_TUNING.leaseMs);
        const [reclaimed] = await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + TEST_JOB_RUNNER_TUNING.leaseMs) });
        await jobs.markSucceeded(reclaimed, time.now(), { changedCount: 0 });
        throw new Error('first try failed late');
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 2 });
    expect(only(jobs).lastError).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('gives up with an error log on a job whose leases lapsed on every try, without running it a fifth time', async () => {
    const { jobs, handler, runner, time, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
    for (let lapsed = 0; lapsed < 4; lapsed++) {
      await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + TEST_JOB_RUNNER_TUNING.leaseMs) });
      time.advance(TEST_JOB_RUNNER_TUNING.leaseMs);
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
    await jobs.enqueueAll([{ type, payload: syncPayload(), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
    for (let lapsed = 0; lapsed < 4; lapsed++) {
      await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + TEST_JOB_RUNNER_TUNING.leaseMs) });
      time.advance(TEST_JOB_RUNNER_TUNING.leaseMs);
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
    await lapseEveryLease(context, BackgroundJobType.SETTLE_GAME_CONTEST);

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
    const { jobs, handler, runner, seed } = setup({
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
      await jobs.enqueueAll([seed.request(BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(index), { dedupeKey: null })]);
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
    const { jobs, runner, seed } = setup({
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
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(index));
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
    const { runner, seed } = setup({
      concurrency: 2,
      handler: async (payload) => {
        if (payload.sportEventId === eventIdOf(1)) {
          await new Promise<void>((resolve) => { releaseSlow = resolve; });
        }
        finished.push(payload.sportEventId);
        return { changedCount: 0 };
      },
    });
    seed.wakes(runner);
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(1));
    const draining = runner.drain();
    await new Promise((resolve) => { setImmediate(resolve); });

    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(2));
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
    const { jobs, handler, runner, queue, seed } = setup({
      handler: async () => {
        const next = queueAnother;
        queueAnother = undefined;
        await next?.();
        return { changedCount: 0 };
      },
    });
    queue.wakes(runner);
    queueAnother = async () => { await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(2)); };
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(1), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);

    await runner.drain();

    expect(handler).toHaveBeenCalledTimes(2);
    expect(jobs.rows.map((row) => row.status)).toEqual([BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.SUCCEEDED]);
  });

  it('once stopped, claims nothing more, while the job in flight still finishes', async () => {
    let release: (() => void) | undefined;
    const { jobs, handler, runner, seed } = setup({
      concurrency: 1,
      handler: async () => {
        await new Promise<void>((resolve) => { release = resolve; });
        return { changedCount: 0 };
      },
    });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(1));
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(2));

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
    const { jobs, handler, runner, logger, seed } = setup();
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
    jest.spyOn(jobs, 'claimDue').mockRejectedValueOnce(new Error('connection reset'));

    await expect(runner.drain()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.runner.failure' }), expect.any(String));

    await runner.drain();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('records a failure with its cause, and a thrown value that is not an Error as text', async () => {
    const failures = [new Error('sync failed', { cause: new Error('provider timed out') }), 'rate limited'];
    const { jobs, runner, seed } = setup({ handler: async () => { throw failures.shift() as unknown; } });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(1));
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload(2));

    await runner.drain();

    expect(jobs.rows.map((row) => row.lastError).sort((left, right) => String(left).localeCompare(String(right))))
      .toEqual(['rate limited', 'sync failed: provider timed out']);
  });

  it('logs a failure it cannot record and leaves the job for its lease to lapse', async () => {
    const { jobs, runner, logger, seed } = setup({ handler: () => Promise.reject(new Error('provider timed out')) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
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
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
    for (let lapsed = 0; lapsed < 4; lapsed++) {
      await jobs.claimDue({ now: time.now(), limit: 1, leaseUntil: new Date(time.now().getTime() + TEST_JOB_RUNNER_TUNING.leaseMs) });
      time.advance(TEST_JOB_RUNNER_TUNING.leaseMs);
    }
    jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

    await runner.drain();

    expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records nothing, and warns, when another task claimed a job with a bad payload again before this one could fail it', async () => {
    const { jobs, handler, runner, logger } = setup();
    await jobs.enqueueAll([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: { sportEventId: '' }, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
    jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

    await runner.drain();

    expect(handler).not.toHaveBeenCalled();
    expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records no retry, and warns, when another task claimed a failed job again before this one could queue its retry', async () => {
    const { jobs, runner, logger, seed } = setup({ handler: () => Promise.reject(new Error('provider timed out')) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
    jest.spyOn(jobs, 'markRetry').mockResolvedValueOnce(false);

    await runner.drain();

    expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 1 });
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.retry' }), expect.any(String));
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
  });

  it('records no final failure, and warns, when another task claimed a job on its last try again before this one could fail it', async () => {
    const { jobs, runner, time, logger, seed } = setup({ handler: () => Promise.reject(new Error('provider timed out')) });
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());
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
    const { jobs, runner, logger, seed } = setup();
    await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

    runner.start();
    runner.start();
    await runner.stop();
    await runner.stop();

    expect(callsLogging(logger.info, 'backgroundJobs.runner.start')).toHaveLength(1);
    expect(only(jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });
  describe('a job with items ends by the one rule, and a failed job is run again by what its type says (#4476)', () => {
    const ok = (name: string): JobPart => ({ name, write: () => Promise.resolve() });
    const failing = (name: string, error: unknown = new Error(`${name} could not be written`)): JobPart => ({ name, write: () => Promise.reject(error) });

    /** A league events sync over these parts, whose close answers each failed part as an item error and `done` items done. */
    function partsSetup(parts: readonly JobPart[], close: (failed: readonly FailedJobPart[]) => Promise<BackgroundJobAnswer<BackgroundJobOutcomeWithItems>>) {
      const time = clock();
      const jobs = inMemoryBackgroundJobs(time.now);
      const logger = fakeLogger();
      const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ SYNC_LEAGUE_EVENTS: { parts: () => Promise.resolve({ parts, close }) } }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, logger, sleep: () => Promise.resolve() });
      const run = async () => {
        await enqueueOne(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START }), BackgroundJobType.SYNC_LEAGUE_EVENTS, leagueEventsPayload());
        await runner.drain();
      };
      /** Every try the queue gives a failing league events sync: the first, then one after each wait of its retries. */
      const runEveryTry = async () => {
        await run();
        for (const delay of TEST_JOB_RUNNER_TUNING.retryDelaysMs) {
          time.advance(delay);
          await runner.drain();
        }
      };
      return { time, jobs, logger, run, runEveryTry };
    }
    const ADMIN_START = { trigger: JobTrigger.ADMIN, startedByUserId: eventIdOf(7) };
    /**
     * A field sync, a type its schedule runs again (`rerunBy` SCHEDULE), whose handler throws, queued
     * through the door that states how it started: the sync tick's, a person's own request or a follow-up.
     */
    function scheduledSetup(startedAs: JobStartedAs, start: typeof TEST_JOB_START | typeof ADMIN_START = TEST_JOB_START) {
      const time = clock();
      const jobs = inMemoryBackgroundJobs(time.now);
      const logger = fakeLogger();
      const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ SYNC_EVENT_FIELD: () => Promise.reject(new Error('the provider is down')) }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, logger, sleep: () => Promise.resolve() });
      const followUps = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => start });
      const door = startedAs === JobStartedAs.SCHEDULE_RUN ? scheduleDoorOf(followUps, JobSchedule.SYNC_TICK) : followUps.as(startedAs);
      const run = async () => {
        await enqueueOne(door, BackgroundJobType.SYNC_EVENT_FIELD, { of: EventSyncOf.OWN_RUN, ...syncPayload() });
        await runner.drain();
      };
      return { jobs, logger, run };
    }
    /** A close that answers `done` items done and each failed part as an item error of `errorType`. */
    const itemsClose = (done: number, errorType: JobErrorType = JobErrorType.OTHER) => (failed: readonly FailedJobPart[]): Promise<BackgroundJobAnswer<BackgroundJobOutcomeWithItems>> =>
      Promise.resolve({ changedCount: done, result: { syncRunId: 'run-1' }, itemErrors: { done, failed: failed.map((part) => ({ name: part.name, errorType, error: String(part.error) })) } });

    /** A league events sync whose close answers what its sync run counted of the provider's rows. */
    const rowsClose = (feedRows: ItemCounts) => () => Promise.resolve({ changedCount: feedRows.done, result: { syncRunId: 'run-1' }, feedRows });

    it('ends a job whose feed had a row it could not use COMPLETED_WITH_ITEM_ERRORS, as its run, keeping the count on the run alone, and does not queue it again (#4494)', async () => {
      const { jobs, logger, run } = partsSetup([ok('feed')], rowsClose({ done: 4, failed: 1 }));

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, attempts: 1, itemErrorCount: 0, changedCount: 4, result: { syncRunId: 'run-1' } });
      expect(loggedEntries(logger.warn).find((entry) => entry.action === 'backgroundJobs.completedWithItemErrors')?.data).toMatchObject({ itemErrorCount: 1 });
    });

    it('ends a job whose feed\'s every row was used, and one whose feed had none, SUCCEEDED', async () => {
      for (const feedRows of [{ done: 4, failed: 0 }, { done: 0, failed: 0 }]) {
        const { jobs, run } = partsSetup([ok('feed')], rowsClose(feedRows));
        await run();
        expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, itemErrorCount: 0 });
      }
    });

    it('fails a job not one of whose feed\'s rows could be used, as NO_ITEM_DONE', async () => {
      const { jobs, runEveryTry } = partsSetup([ok('feed')], rowsClose({ done: 0, failed: 2 }));

      await runEveryTry();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, errorType: JobErrorType.NO_ITEM_DONE, lastError: 'Not one of the 2 rows the provider sent could be used' });
    });

    it('ends a job one part of which failed COMPLETED_WITH_ITEM_ERRORS, with its count and the failed item on its result, and does not queue it again', async () => {
      const { jobs, logger, run, time } = partsSetup([ok('season:a'), failing('season:b'), ok('season:c')], itemsClose(2));

      await run();

      const job = only(jobs);
      expect(job).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, attempts: 1, itemErrorCount: 1, changedCount: 2, completedAt: time.now() });
      expect(job.lastError).toBeUndefined();
      expect(job.result).toMatchObject({ syncRunId: 'run-1' });
      expect(keptItemErrorsIn(job.result)).toEqual({ count: 1, items: [{ name: 'season:b', errorType: JobErrorType.OTHER, error: 'Error: season:b could not be written' }] });
      expect(loggedEntries(logger.warn).find((entry) => entry.action === 'backgroundJobs.completedWithItemErrors')?.data).toMatchObject({ jobId: job.id, itemErrorCount: 1 });
      expect(loggedEntries(logger.error).map((entry) => entry.action)).toEqual(['backgroundJobs.partFailed']);
    });

    it('writes the jobs the answer queues when the job completed with item errors', async () => {
      const { jobs, run } = partsSetup([ok('season:a'), failing('season:b')], async (failed) => new QueuesJobs(
        [{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }],
        () => ({ changedCount: 1, itemErrors: { done: 1, failed: failed.map((part) => ({ name: part.name, errorType: JobErrorType.OTHER, error: 'failed' })) } }),
      ));

      await run();

      expect(jobs.rows.map((row) => [row.type, row.status])).toEqual([
        [BackgroundJobType.SYNC_LEAGUE_EVENTS, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS],
        [BackgroundJobType.RELEASE_SPORT_EVENT, BackgroundJobStatus.QUEUED],
      ]);
    });

    it('ends a job SUCCEEDED with no item error count when its close answers items and none failed', async () => {
      const { jobs, run } = partsSetup([ok('season:a')], itemsClose(1));

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, itemErrorCount: 0 });
      expect(keptItemErrorsIn(only(jobs).result)).toBeNull();
    });

    it('queues a job not one item of which was done for the queue\'s next try, as a failed try', async () => {
      const { jobs, logger, run } = partsSetup([failing('season:a'), failing('season:b')], itemsClose(0));

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, errorType: JobErrorType.NO_ITEM_DONE });
      expect(loggedEntries(logger.warn).find((entry) => entry.action === 'backgroundJobs.retry')?.data).toMatchObject({ rerunBy: BackgroundJobRerunBy.QUEUE, itemErrorCount: 2 });
    });

    it('fails a job not one item of which was done on its last try, as NO_ITEM_DONE with the items kept', async () => {
      const { jobs, logger, runEveryTry } = partsSetup([failing('season:a'), failing('season:b')], itemsClose(0));

      await runEveryTry();

      const job = only(jobs);
      expect(job).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 4, itemErrorCount: 2, errorType: JobErrorType.NO_ITEM_DONE });
      expect(job.lastError).toBe('Not one item was done: 2 failed, the first season:a: Error: season:a could not be written');
      expect(keptItemErrorsIn(job.result)?.count).toBe(2);
      expect(loggedEntries(logger.error).find((entry) => entry.action === 'backgroundJobs.failed')?.data).toMatchObject({ jobId: job.id, itemErrorCount: 2, rerunBy: BackgroundJobRerunBy.QUEUE, errorType: JobErrorType.NO_ITEM_DONE });
    });

    it('fails a job whose every item failed because the source did not answer with that error kind, not NO_ITEM_DONE', async () => {
      const { jobs, runEveryTry } = partsSetup([failing('season:a'), failing('season:b')], itemsClose(0, JobErrorType.PROVIDER_ERROR));

      await runEveryTry();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, errorType: JobErrorType.PROVIDER_ERROR, itemErrorCount: 2 });
    });

    it('queues a job again for when the provider will answer, without counting the try, when not one item was done and its first failed part was rate limited', async () => {
      const retryAt = new Date(START + 2 * MINUTE);
      const { jobs, logger, run } = partsSetup([failing('season:a', new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, retryAt, 'its circuit is open')), failing('season:b')], itemsClose(0));

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0, runAt: retryAt });
      expect(loggedEntries(logger.warn).map((entry) => entry.action)).toContain('backgroundJobs.deferred');
    });

    it('fails a job whose close throws, keeping no item error count, though its parts committed', async () => {
      const { jobs, runEveryTry } = partsSetup([ok('season:a')], () => Promise.reject(new Error('the run could not be closed')));

      await runEveryTry();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, itemErrorCount: 0, errorType: JobErrorType.OTHER });
      expect(only(jobs).lastError).toContain('the run could not be closed');
    });

    it('records no end, and warns, when another task claimed the job again before its item errors could be recorded', async () => {
      const { jobs, logger, run } = partsSetup([ok('season:a'), failing('season:b')], itemsClose(1));
      jest.spyOn(jobs, 'markCompletedWithItemErrors').mockResolvedValueOnce(false);

      await run();

      expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
    });

    it('records no failure, and warns, when another task claimed a job not one item of which was done before its last try could fail it', async () => {
      const { jobs, logger, runEveryTry } = partsSetup([failing('season:a')], itemsClose(0));
      jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

      await runEveryTry();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 4 });
      expect(new Set(loggedEntries(logger.error).map((entry) => entry.action))).toEqual(new Set(['backgroundJobs.partFailed']));
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
    });

    it('fails a job in parts whose type has no items of its first failed part\'s error, whatever its close answered, keeping no item errors and queueing none of its jobs', async () => {
      const time = clock();
      const jobs = inMemoryBackgroundJobs(time.now);
      const closed: string[][] = [];
      const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ CHECK_PROVIDER_FINDINGS: { parts: () => Promise.resolve({
        parts: [ok('check:a'), failing('check:b', new PermanentBackgroundJobError('check b could not be written')), failing('check:c')],
        close: async (failed) => {
          closed.push(failed.map((part) => part.name));
          return new QueuesJobs([{ type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: syncPayload(), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }], () => ({ changedCount: 1 }));
        },
      }) } }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, logger: fakeLogger(), sleep: () => Promise.resolve() });
      await enqueueOne(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START }), BackgroundJobType.CHECK_PROVIDER_FINDINGS, { providerCode: ProviderCode.BALLDONTLIE });

      await runner.drain();

      expect(closed).toEqual([['check:b', 'check:c']]);
      expect(only(jobs)).toMatchObject({ type: BackgroundJobType.CHECK_PROVIDER_FINDINGS, status: BackgroundJobStatus.FAILED, attempts: 1, itemErrorCount: 0, lastError: 'check b could not be written' });
      expect(only(jobs).changedCount).toBeUndefined();
    });

    it('records no failure, and warns, when another task claimed a job in parts with no items before its failed part could fail it', async () => {
      const time = clock();
      const jobs = inMemoryBackgroundJobs(time.now);
      const logger = fakeLogger();
      const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({ CHECK_PROVIDER_FINDINGS: { parts: () => Promise.resolve({ parts: [failing('check:a')], close: () => Promise.resolve({ changedCount: 0 }) }) } }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, logger, sleep: () => Promise.resolve() });
      await enqueueOne(scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START }), JobSchedule.SYNC_TICK), BackgroundJobType.CHECK_PROVIDER_FINDINGS, { providerCode: ProviderCode.BALLDONTLIE });
      jest.spyOn(jobs, 'markFailed').mockResolvedValueOnce(false);

      await runner.drain();

      expect(only(jobs).status).toBe(BackgroundJobStatus.RUNNING);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.claimLost' }), expect.any(String));
    });

    it('fails a field sync the sync tick queued at once when its handler throws, with no retry: the next tick is the rerun', async () => {
      const { jobs, logger, run } = scheduledSetup(JobStartedAs.SCHEDULE_RUN);

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1, startedAs: JobStartedAs.SCHEDULE_RUN });
      expect(loggedEntries(logger.error).find((entry) => entry.action === 'backgroundJobs.failed')?.data).toMatchObject({ rerunBy: BackgroundJobRerunBy.SCHEDULE, itemErrorCount: 0 });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('fails a root admin Sync now of a field at once, as theirs to run again', async () => {
      const { jobs, logger, run } = scheduledSetup(JobStartedAs.OWN_REQUEST, ADMIN_START);

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1, startedAs: JobStartedAs.OWN_REQUEST });
      expect(loggedEntries(logger.error).find((entry) => entry.action === 'backgroundJobs.failed')?.data).toMatchObject({ rerunBy: BackgroundJobRerunBy.STARTER });
    });

    it('does not queue again a failed box score read that a job waiting on final box scores asked for, and the waiting job\'s next look asks for it again', async () => {
      const time = clock();
      const jobs = inMemoryBackgroundJobs(time.now);
      const followUps = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: time.now, jobs, currentStart: testCurrentJobStart });
      const waitDoor = scheduleDoorOf(followUps, JobSchedule.FINAL_BOX_SCORE_WAIT);
      const read = () => syncEventBoxScoresJob(waitDoor, { sportLeagueId: eventIdOf(1), sportEventId: eventIdOf(2), sportEventRoundMatchGameIds: [eventIdOf(3)] }, {});
      const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs, handlers: jobHandlers({
        // The waiting job: each look asks for the read and looks again in two minutes.
        RELEASE_SPORT_EVENT: async () => new QueuesJobs([read()], () => new RunAgainLater(new Date(time.now().getTime() + 2 * MINUTE), 'waiting on final box scores')),
        SYNC_EVENT_BOX_SCORES: () => Promise.reject(new Error('the provider is down')),
      }), abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, logger: fakeLogger(), sleep: () => Promise.resolve() });
      const reads = () => jobs.rows.filter((row) => row.type === BackgroundJobType.SYNC_EVENT_BOX_SCORES).map((row) => [row.status, row.attempts, row.startedAs]);
      await enqueueOne(followUps, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

      await runner.drain();

      const failedOnce = [BackgroundJobStatus.FAILED, 1, JobStartedAs.SCHEDULE_RUN];
      expect(reads()).toEqual([failedOnce]);
      time.advance(2 * MINUTE);
      await runner.drain();

      expect(reads()).toEqual([failedOnce, failedOnce]);
    });

    it.each([
      ['a job queued', TEST_JOB_START],
      ['a root admin entering a result queued', ADMIN_START],
    ] as const)('queues a failed field sync that %s as a follow-up for its retry, since no schedule is sure to read its event', async (_who, start) => {
      const { jobs, logger, run } = scheduledSetup(JobStartedAs.FOLLOW_UP, start);

      await run();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, trigger: start.trigger, startedAs: JobStartedAs.FOLLOW_UP });
      expect(loggedEntries(logger.warn).find((entry) => entry.action === 'backgroundJobs.retry')?.data).toMatchObject({ rerunBy: BackgroundJobRerunBy.QUEUE });
    });

    it('queues a failed job of a type the queue runs again for its retry, naming the queue on its log line', async () => {
      const { jobs, logger, runner, seed } = setup({ handler: () => Promise.reject(new Error('the database dropped the connection')) });
      await enqueueOne(seed, BackgroundJobType.RELEASE_SPORT_EVENT, syncPayload());

      await runner.drain();

      expect(only(jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1 });
      expect(loggedEntries(logger.warn).find((entry) => entry.action === 'backgroundJobs.retry')?.data).toMatchObject({ rerunBy: BackgroundJobRerunBy.QUEUE, itemErrorCount: 0 });
    });
  });
});
