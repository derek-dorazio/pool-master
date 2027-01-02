/**
 * A job with items, as the job runner runs it (#4552): its list saves its items once, the item
 * slots run each in tries of its own, and the runner closes the job from one count of its own
 * items. Over the in-memory job store the contract suite holds to the Prisma adapter.
 */
import {
  BackgroundJobStatus,
  BackgroundJobStep,
  BackgroundJobSubjectKind,
  BackgroundJobType,
  ItemsEnd,
  JobErrorType,
  JobItemStatus,
  JobStartedAs,
  type JobEndOfItems,
  type JobItemRequest,
} from '@poolmaster/shared/domain';
import {
  BackgroundJobQueue,
  BackgroundJobRunner,
  JobItemQueues,
  JobItemWait,
  PermanentBackgroundJobError,
  type BackgroundJobPayload,
  type JobItemAnswer,
  type JobItemContext,
  type WithItems,
} from '../../../packages/core-api/src/modules/background-jobs';
import { fakeLogger, loggedEntries } from '../../support/fake-logger';
import { inMemoryBackgroundJobs, jobHandlers, TEST_JOB_START, testJobStarts, type InMemoryBackgroundJobs } from '../../support/in-memory-background-jobs';
import type { UnitOfWork } from '@poolmaster/shared/db';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { enqueueOne } from '../../support/enqueue-one';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { expectDefined } from '../../support/expect-defined';
import { mockFn } from '../../support/mock-fn';

const START = new Date('2026-11-07T12:00:00.000Z').getTime();
const MINUTE = 60_000;
const RETRIES = TEST_JOB_RUNNER_TUNING.retryDelaysMs;

type SettlePayload = BackgroundJobPayload<typeof BackgroundJobType.SETTLE_SLOT_CONTESTS>;
type Handler = WithItems<SettlePayload>;
type ItemFn = (payload: SettlePayload, item: JobItemRequest, context: JobItemContext) => Promise<JobItemAnswer>;

const PAYLOAD: SettlePayload = { seasonSlotId: 'season-slot-1', settleAt: new Date(START).toISOString() };

function contestId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

/** `count` contests, as a slot's settle lists them. */
function contests(count: number): JobItemRequest[] {
  return Array.from({ length: count }, (_, index) => ({ subject: { kind: BackgroundJobSubjectKind.CONTEST, id: contestId(index + 1) }, name: `Pool ${String(index + 1)}` }));
}

/** A unit of work that runs its work at once and records how each unit ended: 'committed', or the name of the error that undid it. */
function recordingUnitOfWork(): { unitOfWork: UnitOfWork; ends: string[] } {
  const ends: string[] = [];
  const unitOfWork: UnitOfWork = {
    ...passThroughUnitOfWork,
    run: async (work) => {
      try {
        const result = await work();
        ends.push('committed');
        return result;
      } catch (err) {
        ends.push(err instanceof Error ? err.constructor.name : 'unknown');
        throw err;
      }
    },
  };
  return { unitOfWork, ends };
}

function clock() {
  let now = START;
  return { now: () => new Date(now), advance: (ms: number) => { now += ms; } };
}

function setup(options: {
  items?: readonly JobItemRequest[];
  list?: Handler['list'];
  item?: ItemFn;
  fetchItem?: (payload: SettlePayload, item: JobItemRequest, context: JobItemContext) => Promise<() => Promise<JobItemAnswer>>;
  close?: Handler['close'];
  itemConcurrency?: number;
  concurrency?: number;
  unitOfWork?: UnitOfWork;
} = {}) {
  const time = clock();
  const jobs = inMemoryBackgroundJobs(time.now);
  const logger = fakeLogger();
  const list = mockFn<Handler['list']>(options.list ?? (async () => options.items ?? contests(3)));
  const item = mockFn<ItemFn>(options.item ?? (async () => ({ changedCount: 1 })));
  const close = mockFn<NonNullable<Handler['close']>>(options.close ?? (async () => undefined));
  const releases = mockFn<(payload: BackgroundJobPayload<typeof BackgroundJobType.RELEASE_SPORT_EVENT>) => Promise<{ changedCount: number }>>(async () => ({ changedCount: 0 }));
  const handlers = jobHandlers({
    SETTLE_SLOT_CONTESTS: { list, item: options.fetchItem === undefined ? item : { fetch: options.fetchItem }, close },
    RELEASE_SPORT_EVENT: releases,
  });
  const runnerOver = () => new BackgroundJobRunner({
    backgroundJobTypeDefinitions,
    tuning: { ...TEST_JOB_RUNNER_TUNING, ...(options.itemConcurrency !== undefined && { itemConcurrency: options.itemConcurrency }), ...(options.concurrency !== undefined && { concurrency: options.concurrency }) },
    starts: testJobStarts,
    unitOfWork: options.unitOfWork ?? passThroughUnitOfWork,
    jobs,
    handlers,
    abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) },
    logger,
    now: time.now,
    sleep: () => Promise.resolve(),
  });
  const runner = runnerOver();
  const seed = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: time.now, jobs, currentStart: () => TEST_JOB_START });
  const queueSettle = () => enqueueOne(seed, BackgroundJobType.SETTLE_SLOT_CONTESTS, PAYLOAD);
  return { time, jobs, logger, list, item, close, releases, runner, runnerOver, seed, queueSettle };
}

/** The one job with items a test queued. */
function settleJob(jobs: InMemoryBackgroundJobs) {
  const found = jobs.rows.filter((row) => row.type === BackgroundJobType.SETTLE_SLOT_CONTESTS);
  expect(found).toHaveLength(1);
  return expectDefined(found[0]);
}

const statuses = (jobs: InMemoryBackgroundJobs) => jobs.itemRows.map((row) => row.status);
const itemNamed = (jobs: InMemoryBackgroundJobs, name: string) => expectDefined(jobs.itemRows.find((row) => row.name === name));
/** Fails every try of the named item, and does every other. */
const failing = (name: string, error: Error = new Error('No standings to freeze')): ItemFn => async (_payload, item) => {
  if (item.name === name) throw error;
  return { changedCount: 1 };
};
/** Runs what is due, then each retry wait in turn, until every retry of a failing try is spent. */
async function drainThroughRetries({ runner, time }: Pick<ReturnType<typeof setup>, 'runner' | 'time'>): Promise<void> {
  await runner.drain();
  for (const wait of RETRIES) {
    time.advance(wait);
    await runner.drain();
  }
}

describe('a job with items: list, items, close (#4552)', () => {
  it('lists its items once, runs each with the job\'s payload in a try of its own, then closes Done with what its items changed', async () => {
    const context = setup({ item: async (_payload, item) => ({ changedCount: item.name === 'Pool 2' ? 4 : 1 }) });
    await context.queueSettle();

    await context.runner.drain();

    const job = settleJob(context.jobs);
    expect(context.list.mock.calls).toEqual([[PAYLOAD, expect.objectContaining({ jobId: job.id })]]);
    expect(context.item.mock.calls.map(([payload, item, its]) => [payload, item, its.jobId, its.attempt, its.listedAt])).toEqual(
      contests(3).map((item) => [PAYLOAD, item, job.id, 1, context.time.now()]),
    );
    expect(statuses(context.jobs)).toEqual(Array(3).fill(JobItemStatus.SUCCEEDED));
    expect(context.close.mock.calls).toEqual([[PAYLOAD, { end: ItemsEnd.COMPLETED }, expect.objectContaining({ jobId: settleJob(context.jobs).id, startedAs: JobStartedAs.FOLLOW_UP })]]);
    expect(job).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, step: BackgroundJobStep.CLOSE, itemCount: 3, changedCount: 6, itemErrorCount: 0, completedAt: context.time.now() });
    expect(job.leaseUntil).toBeUndefined();
  });

  it('closes a job that lists nothing in the same try, Done with nothing changed, running no item and its close once', async () => {
    const context = setup({ items: [] });
    await context.queueSettle();

    await context.runner.drain();

    expect(context.item).not.toHaveBeenCalled();
    expect(context.close.mock.calls).toEqual([[PAYLOAD, { end: ItemsEnd.COMPLETED }, expect.objectContaining({ jobId: settleJob(context.jobs).id, startedAs: JobStartedAs.FOLLOW_UP })]]);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, step: BackgroundJobStep.CLOSE, itemCount: 0, changedCount: 0, attempts: 1 });
  });

  it('closes a job with no close handler of its own', async () => {
    const time = clock();
    const jobs = inMemoryBackgroundJobs(time.now);
    const runner = new BackgroundJobRunner({
      backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, unitOfWork: passThroughUnitOfWork, jobs,
      handlers: jobHandlers({ SETTLE_SLOT_CONTESTS: { list: async () => contests(2), item: async () => ({ changedCount: 1 }) } }),
      abandonedRuns: { failRunsOfJob: () => Promise.resolve(0) }, now: time.now, sleep: () => Promise.resolve(),
    });
    await enqueueOne(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: time.now, jobs, currentStart: () => TEST_JOB_START }), BackgroundJobType.SETTLE_SLOT_CONTESTS, PAYLOAD);

    await runner.drain();

    expect(settleJob(jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 2 });
  });

  it('runs an item that reads a provider as its fetch, then the write it answers', async () => {
    const steps: string[] = [];
    const context = setup({
      items: contests(1),
      fetchItem: async (_payload, item) => {
        steps.push(`fetch ${item.name}`);
        return async () => { steps.push(`write ${item.name}`); return { changedCount: 5 }; };
      },
    });
    await context.queueSettle();

    await context.runner.drain();

    expect(steps).toEqual(['fetch Pool 1', 'write Pool 1']);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 5 });
  });

  it('keeps its set of items fixed once listed: every later try of an item and the close list nothing again', async () => {
    let tries = 0;
    const context = setup({ item: async () => { tries += 1; if (tries === 1) throw new Error('connection lost'); return { changedCount: 1 }; } });
    await context.queueSettle();

    await drainThroughRetries(context);

    expect(context.list).toHaveBeenCalledTimes(1);
    expect(context.jobs.itemRows).toHaveLength(3);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, itemCount: 3 });
  });
});

describe('a job with items: its end follows its own items (#4552)', () => {
  it('ends Done with item errors when one of 200 items fails every try: the other 199 are done, the failed one keeps its error, and nothing runs the job again', async () => {
    const context = setup({ items: contests(200), item: failing('Pool 77') });
    await context.queueSettle();

    await drainThroughRetries(context);

    const job = settleJob(context.jobs);
    expect(context.jobs.itemRows.filter((row) => row.status === JobItemStatus.SUCCEEDED)).toHaveLength(199);
    expect(itemNamed(context.jobs, 'Pool 77')).toMatchObject({ status: JobItemStatus.FAILED, attempts: RETRIES.length + 1, lastError: 'No standings to freeze', errorType: JobErrorType.OTHER, completedAt: context.time.now() });
    expect(job).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1, changedCount: 199, itemCount: 200 });
    expect(context.close.mock.calls).toEqual([[PAYLOAD, { end: ItemsEnd.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 }, expect.objectContaining({ jobId: settleJob(context.jobs).id, startedAs: JobStartedAs.FOLLOW_UP })]]);
    // Nothing is queued again: a day on, a drain runs no list, no item and no close.
    const calls = [context.list, context.item, context.close].map((mock) => mock.mock.calls.length);
    context.time.advance(24 * 60 * MINUTE);
    await context.runner.drain();
    expect([context.list, context.item, context.close].map((mock) => mock.mock.calls.length)).toEqual(calls);
    expect(context.jobs.rows).toHaveLength(1);
  });

  it('ends Failed, naming its first failed item, when every item fails every try, and is not queued again', async () => {
    const context = setup({ items: contests(2), item: async () => { throw new Error('No standings to freeze'); } });
    await context.queueSettle();

    await drainThroughRetries(context);

    const job = settleJob(context.jobs);
    expect(statuses(context.jobs)).toEqual([JobItemStatus.FAILED, JobItemStatus.FAILED]);
    expect(job).toMatchObject({
      status: BackgroundJobStatus.FAILED,
      step: BackgroundJobStep.CLOSE,
      itemErrorCount: 2,
      errorType: JobErrorType.NO_ITEM_DONE,
      lastError: 'Not one item was done: 2 failed, the first Pool 1: No standings to freeze',
    });
    const closed = context.close.mock.calls.map(([, end]): JobEndOfItems['end'] => end.end);
    expect(closed).toEqual([ItemsEnd.FAILED]);
    context.time.advance(24 * 60 * MINUTE);
    await context.runner.drain();
    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.FAILED);
    expect(context.item).toHaveBeenCalledTimes(2 * (RETRIES.length + 1));
  });

  it('fails an item for good at once, with no further try, when its work says no try can fix it', async () => {
    const context = setup({ items: contests(2), item: failing('Pool 1', new PermanentBackgroundJobError('The contest never went live')) });
    await context.queueSettle();

    await context.runner.drain();

    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.FAILED, attempts: 1, lastError: 'The contest never went live' });
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 });
  });

  it('tries a failed item again after each retry wait and not before, while its job waits on it, still running', async () => {
    let tries = 0;
    const context = setup({ items: contests(1), item: async () => { tries += 1; if (tries < 3) throw new Error('connection lost'); return { changedCount: 1 }; } });
    await context.queueSettle();

    await context.runner.drain();
    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.QUEUED, attempts: 1, lastError: 'connection lost', runAt: new Date(START + expectDefined(RETRIES[0])) });
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS });
    context.time.advance(expectDefined(RETRIES[0]) - 1);
    await context.runner.drain();
    expect(tries).toBe(1);

    context.time.advance(1);
    await context.runner.drain();
    context.time.advance(expectDefined(RETRIES[1]));
    await context.runner.drain();

    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.SUCCEEDED, attempts: 3 });
    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('logs one line for a failed try of an item and one for an item that failed for good, each naming the item and its job', async () => {
    const context = setup({ items: contests(1), item: failing('Pool 1') });
    await context.queueSettle();

    await drainThroughRetries(context);

    const job = settleJob(context.jobs);
    const retried = loggedEntries(context.logger.warn).filter((entry) => entry.action === 'backgroundJobs.item.retry');
    const failed = loggedEntries(context.logger.error).filter((entry) => entry.action === 'backgroundJobs.item.failed');
    expect(retried).toHaveLength(RETRIES.length);
    expect(failed.map((entry) => entry.data)).toEqual([expect.objectContaining({ jobId: job.id, item: 'Pool 1', type: BackgroundJobType.SETTLE_SLOT_CONTESTS, error: 'No standings to freeze' })]);
  });
});

describe('a job with items: an item that waits (#4552)', () => {
  it('leaves a waiting item queued for the time it names, without counting a try, and its job running until the wait is over', async () => {
    const until = new Date(START + 2 * MINUTE);
    let asked = 0;
    const context = setup({ items: contests(2), item: async (_payload, item) => {
      if (item.name !== 'Pool 2') return { changedCount: 1 };
      asked += 1;
      return asked === 1 ? new JobItemWait(until, 'waits on final box scores', { endsAt: new Date(START + 24 * 60 * MINUTE), failsWith: 'Final box scores never arrived' }) : { changedCount: 2 };
    } });
    await context.queueSettle();

    await context.runner.drain();

    expect(itemNamed(context.jobs, 'Pool 2')).toMatchObject({ status: JobItemStatus.QUEUED, attempts: 0, runAt: until });
    expect(itemNamed(context.jobs, 'Pool 2').lastError).toBeUndefined();
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS });
    expect(context.close).not.toHaveBeenCalled();

    context.time.advance(2 * MINUTE);
    await context.runner.drain();

    expect(itemNamed(context.jobs, 'Pool 2')).toMatchObject({ status: JobItemStatus.SUCCEEDED, attempts: 1 });
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 3 });
  });

  it('queues the jobs an item answers, with its wait or with its count', async () => {
    const context = setup({ items: contests(2), item: async (_payload, item) => (item.name === 'Pool 1'
      ? new JobItemQueues([context.seed.request(BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: contestId(901) }, { dedupeKey: null })], new JobItemWait(new Date(START + MINUTE), 'waits', { endsAt: new Date(START + 24 * 60 * MINUTE), failsWith: 'Final box scores never arrived' }))
      : new JobItemQueues([context.seed.request(BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: contestId(902) }, { dedupeKey: null })], { changedCount: 1 })) });
    await context.queueSettle();

    await context.runner.drain();

    expect(context.releases.mock.calls.map(([payload]) => payload.sportEventId).sort()).toEqual([contestId(901), contestId(902)]);
    expect(itemNamed(context.jobs, 'Pool 1').status).toBe(JobItemStatus.QUEUED);
    expect(itemNamed(context.jobs, 'Pool 2')).toMatchObject({ status: JobItemStatus.SUCCEEDED, changedCount: 1 });
  });

  it('fails an item for good with its wait\'s words once the wait reaches its stated end, keeping nothing that try wrote or queued, and ends its job, which waits no longer', async () => {
    const context = setup({ items: contests(1), item: async () => new JobItemQueues(
      [context.seed.request(BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: contestId(903) }, { dedupeKey: null })],
      new JobItemWait(new Date(context.time.now().getTime() + 12 * 60 * MINUTE), 'waits on final box scores', { endsAt: new Date(START + 24 * 60 * MINUTE), failsWith: 'Final box scores never arrived' }),
    ) });
    await context.queueSettle();

    await context.runner.drain();
    context.time.advance(12 * 60 * MINUTE);
    await context.runner.drain();
    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.RUNNING);
    const queuedWhileWaiting = context.releases.mock.calls.length;
    context.time.advance(12 * 60 * MINUTE);
    await context.runner.drain();

    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.FAILED, attempts: 1, lastError: 'Final box scores never arrived' });
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.FAILED, lastError: 'Not one item was done: 1 failed, the first Pool 1: Final box scores never arrived' });
    // The try that reached the end queued nothing: each earlier wait queued its one job.
    expect([queuedWhileWaiting, context.releases.mock.calls.length]).toEqual([2, 2]);
  });

  it('never looks again later than a wait\'s end: a wait asking for a time past it is due at the end', async () => {
    const endsAt = new Date(START + 10 * MINUTE);
    const context = setup({ items: contests(1), item: async () => new JobItemWait(new Date(START + 60 * MINUTE), 'waits', { endsAt, failsWith: 'It never came' }) });
    await context.queueSettle();

    await context.runner.drain();

    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.QUEUED, attempts: 0, runAt: endsAt });
  });
});

describe('a job with items: a task that stops part way (#4552)', () => {
  it('leaves no item and no step change when its list throws, and lists afresh on the job\'s next try', async () => {
    let tries = 0;
    const context = setup({ list: async () => { tries += 1; if (tries === 1) throw new Error('connection reset'); return contests(2); } });
    await context.queueSettle();

    await context.runner.drain();

    expect(context.jobs.itemRows).toEqual([]);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, step: BackgroundJobStep.LIST, attempts: 1, lastError: 'connection reset' });
    expect(settleJob(context.jobs).itemCount).toBeUndefined();

    context.time.advance(expectDefined(RETRIES[0]));
    await context.runner.drain();

    expect(context.jobs.itemRows).toHaveLength(2);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, itemCount: 2 });
  });

  it('runs an item again on any task once the lease of a try that stopped mid-run has ended, and not before', async () => {
    const context = setup({ items: contests(1) });
    await context.queueSettle();
    // The task lists, claims the item and stops before its try ends.
    const [job] = await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });
    await context.jobs.markListed(expectDefined(job), contests(1), context.time.now());
    await context.jobs.items.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });

    context.time.advance(TEST_JOB_RUNNER_TUNING.leaseMs - 1);
    await context.runner.drain();
    expect(context.item).not.toHaveBeenCalled();
    context.time.advance(1);
    await context.runner.drain();

    expect(context.item).toHaveBeenCalledTimes(1);
    expect(expectDefined(context.item.mock.calls[0])[2].attempt).toBe(2);
    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });

  it('fails an item whose lease lapsed on every try, Timeout, running its work no more, and ends its job from that', async () => {
    const context = setup({ items: contests(2) });
    await context.queueSettle();
    const [job] = await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });
    await context.jobs.markListed(expectDefined(job), contests(2), context.time.now());
    // Each task that claims Pool 1 stops mid-run: its lease lapses once more than it has tries.
    const stuck = itemNamed(context.jobs, 'Pool 1');
    Object.assign(stuck, { status: JobItemStatus.RUNNING, attempts: RETRIES.length + 1, leaseUntil: context.time.now() });

    await context.runner.drain();

    expect(context.item.mock.calls.map(([, item]) => item.name)).toEqual(['Pool 2']);
    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.FAILED, errorType: JobErrorType.TIMEOUT, lastError: 'Gave up: every lease on this item lapsed' });
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 });
    expect(loggedEntries(context.logger.error).map((entry) => entry.action)).toContain('backgroundJobs.item.abandoned');
  });

  it('closes a job whose last item ended on a task that stopped before the close: the next pass of any task claims the close', async () => {
    const context = setup({ items: contests(1) });
    await context.queueSettle();
    const [job] = await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });
    await context.jobs.markListed(expectDefined(job), contests(1), context.time.now());
    const [claimed] = await context.jobs.items.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });
    await context.jobs.items.markSucceeded(expectDefined(claimed).item, context.time.now(), { changedCount: 7 });

    await context.runner.drain();

    expect(context.item).not.toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 7 });
  });

  it('tries a close that threw again at its close step after the retry wait, listing and running nothing a second time', async () => {
    let closes = 0;
    const context = setup({ items: contests(2), close: async () => { closes += 1; if (closes === 1) throw new Error('connection lost'); } });
    await context.queueSettle();

    await context.runner.drain();

    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.QUEUED, step: BackgroundJobStep.CLOSE, attempts: 1, lastError: 'connection lost' });
    context.time.advance(expectDefined(RETRIES[0]));
    await context.runner.drain();

    expect([context.list.mock.calls.length, context.item.mock.calls.length, closes]).toEqual([1, 2, 2]);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 2, attempts: 2 });
  });

  it('closes again, once, a close whose task stopped mid-close, after its lease has ended', async () => {
    const context = setup({ items: contests(1) });
    await context.queueSettle();
    await context.runner.drain();
    // The close's task stopped before its write: the job reads running at its close, under a lease.
    Object.assign(settleJob(context.jobs), { status: BackgroundJobStatus.RUNNING, completedAt: undefined, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });

    await context.runner.drain();
    expect(context.close).toHaveBeenCalledTimes(1);
    context.time.advance(TEST_JOB_RUNNER_TUNING.leaseMs);
    await context.runner.drain();

    expect(context.close).toHaveBeenCalledTimes(2);
    expect([context.list.mock.calls.length, context.item.mock.calls.length]).toEqual([1, 1]);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 2 });
  });
});

describe('a job with items: slots and tasks (#4552)', () => {
  it('throws an item\'s whole unit of work away, its writes and the jobs it queued with it, when its try outlived its lease and another task claimed the item', async () => {
    const units = recordingUnitOfWork();
    const lease = TEST_JOB_RUNNER_TUNING.leaseMs;
    const context = setup({ items: contests(1), unitOfWork: units.unitOfWork, item: async () => {
      // The try runs past its lease, and another task claims the item before this one writes its end.
      context.time.advance(lease);
      await context.jobs.items.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(context.time.now().getTime() + lease) });
      return new JobItemQueues([context.seed.request(BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: contestId(904) }, { dedupeKey: null })], { changedCount: 1 });
    } });
    await context.queueSettle();

    await context.runner.drain();

    // The unit holding the handler's work, the queued job and the mark ended in the lost claim, so the database keeps none of it.
    expect(units.ends.filter((end) => end !== 'committed')).toEqual(['ClaimLostError']);
    expect(itemNamed(context.jobs, 'Pool 1')).toMatchObject({ status: JobItemStatus.RUNNING, attempts: 2 });
    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.RUNNING);
    expect(context.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'backgroundJobs.item.claimLost' }), expect.any(String));
  });

  it('throws a close\'s whole unit of work away, the handler\'s close writes with it, when its try outlived its lease and another task claimed the job', async () => {
    const units = recordingUnitOfWork();
    const lease = TEST_JOB_RUNNER_TUNING.leaseMs;
    const context = setup({ items: contests(1), unitOfWork: units.unitOfWork, close: async () => {
      // The close runs past its lease, and another task claims the job for its close before this one writes the end.
      context.time.advance(lease);
      await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(context.time.now().getTime() + lease) });
    } });
    await context.queueSettle();

    await context.runner.drain();

    expect(units.ends.filter((end) => end !== 'committed')).toEqual(['ClaimLostError']);
    // The job is the other task's to end: this try wrote no end on it.
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.CLOSE, attempts: 2 });
  });

  it('records the failure of a close that throws in the try that listed nothing, and retries the job at its close without listing again', async () => {
    let closes = 0;
    const context = setup({ items: [], close: async () => {
      closes += 1;
      if (closes === 1) throw new Error('The close could not write');
    } });
    await context.queueSettle();

    await context.runner.drain();

    const failed = settleJob(context.jobs);
    expect([failed.status, failed.step, failed.lastError]).toEqual([BackgroundJobStatus.QUEUED, BackgroundJobStep.CLOSE, 'The close could not write']);

    context.time.advance(expectDefined(RETRIES[0]));
    await context.runner.drain();

    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
    expect([context.list.mock.calls.length, closes]).toEqual([1, 2]);
  });

  it('throws a list\'s whole unit of work away, saving no item, when its try outlived its lease and another task claimed the job', async () => {
    const units = recordingUnitOfWork();
    const lease = TEST_JOB_RUNNER_TUNING.leaseMs;
    const context = setup({ unitOfWork: units.unitOfWork, list: async () => {
      context.time.advance(lease);
      await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(context.time.now().getTime() + lease) });
      return contests(2);
    } });
    await context.queueSettle();

    await context.runner.drain();

    expect(units.ends.filter((end) => end !== 'committed')).toEqual(['ClaimLostError']);
    expect(context.jobs.itemRows).toEqual([]);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.LIST, attempts: 2 });
  });

  it('records no failure for a close that lost its claim in the try that listed nothing: the job is the other task\'s to end', async () => {
    const lease = TEST_JOB_RUNNER_TUNING.leaseMs;
    const context = setup({ items: [], close: async () => {
      context.time.advance(lease);
      await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(context.time.now().getTime() + lease) });
    } });
    await context.queueSettle();

    await context.runner.drain();

    const job = settleJob(context.jobs);
    expect([job.status, job.step, job.attempts, job.lastError]).toEqual([BackgroundJobStatus.RUNNING, BackgroundJobStep.CLOSE, 2, undefined]);
  });

  it('fails the try of a close claimed while an item has still to end, ending nothing, since a job closes only once every item has ended', async () => {
    const context = setup({ items: contests(1), item: async () => new JobItemWait(new Date(START + 60 * MINUTE), 'waits', { endsAt: new Date(START + 24 * 60 * MINUTE), failsWith: 'never came' }) });
    await context.queueSettle();
    await context.runner.drain();
    // A state the due rule never makes: the job is put at its close, due, with its item still queued.
    Object.assign(settleJob(context.jobs), { status: BackgroundJobStatus.QUEUED, step: BackgroundJobStep.CLOSE, leaseUntil: undefined });

    await context.runner.drain();

    const job = settleJob(context.jobs);
    expect(job.status).toBe(BackgroundJobStatus.QUEUED);
    expect(job.lastError).toContain('1 item(s) still to end');
    expect(context.close).not.toHaveBeenCalled();
  });

  it('fails an item for good when its job\'s payload no longer passes its schema, running no work for it', async () => {
    const context = setup({ items: contests(1) });
    await context.queueSettle();
    const [job] = await context.jobs.claimDue({ now: context.time.now(), limit: 1, leaseUntil: new Date(START + TEST_JOB_RUNNER_TUNING.leaseMs) });
    await context.jobs.markListed(expectDefined(job), contests(1), context.time.now());
    Object.assign(settleJob(context.jobs), { payload: { seasonSlotId: 7 } });

    await context.runner.drain();

    expect(context.item).not.toHaveBeenCalled();
    const item = itemNamed(context.jobs, 'Pool 1');
    expect(item.status).toBe(JobItemStatus.FAILED);
    expect(item.lastError).toContain('Invalid payload');
  });

  it('lets a long item hold its claim: renewing its lease answers that the item is still its own', async () => {
    const renewed: boolean[] = [];
    const context = setup({ items: contests(1), item: async (_payload, _item, its) => {
      renewed.push(await its.renewLease());
      return { changedCount: 1 };
    } });
    await context.queueSettle();

    await context.runner.drain();

    expect(renewed).toEqual([true]);
    expect(itemNamed(context.jobs, 'Pool 1').status).toBe(JobItemStatus.SUCCEEDED);
  });

  it('fails a job for good, saving no item, when its list names one subject twice', async () => {
    const [pool] = contests(1);
    const context = setup({ items: [expectDefined(pool), { ...expectDefined(pool), name: 'Pool 1 again' }] });
    await context.queueSettle();

    await context.runner.drain();

    expect(context.jobs.itemRows).toEqual([]);
    const job = settleJob(context.jobs);
    expect(job.status).toBe(BackgroundJobStatus.FAILED);
    expect(job.lastError).toContain('names a subject more than once');
    expect(context.item).not.toHaveBeenCalled();
  });

  it('never runs one item twice or closes twice when two runners work the same job at once', async () => {
    const context = setup({ items: contests(40), itemConcurrency: 4 });
    const second = context.runnerOver();
    await context.queueSettle();

    await Promise.all([context.runner.drain(), second.drain()]);

    const ran = context.item.mock.calls.map(([, item]) => item.name);
    expect(ran).toHaveLength(40);
    expect(new Set(ran).size).toBe(40);
    expect([context.list.mock.calls.length, context.close.mock.calls.length]).toEqual([1, 1]);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 40 });
  });

  it('runs at most as many items at once as it has item slots', async () => {
    let running = 0;
    let most = 0;
    const context = setup({ items: contests(12), itemConcurrency: 3, item: async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      running -= 1;
      return { changedCount: 1 };
    } });
    await context.queueSettle();

    await context.runner.drain();

    expect(most).toBe(3);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 12 });
  });

  it('keeps its item slots apart from its job slots: a job with items in progress takes no slot another job needs', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const context = setup({ items: contests(4), concurrency: 1, itemConcurrency: 2, item: async () => { await held; return { changedCount: 1 }; } });
    await context.queueSettle();
    const draining = context.runner.drain();
    // Its items are running and held: the one job slot is free again.
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    await enqueueOne(context.seed, BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: contestId(900) });
    context.runner.wake();
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    await new Promise<void>((resolve) => { setImmediate(resolve); });

    expect(context.releases).toHaveBeenCalledTimes(1);
    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS });

    release();
    await draining;
    expect(settleJob(context.jobs).status).toBe(BackgroundJobStatus.SUCCEEDED);
  });

  it('closes its job as soon as its last item ends, waiting for no poll', async () => {
    const context = setup({ items: contests(5), itemConcurrency: 1 });
    await context.queueSettle();

    // One drain, no clock moved and no poll: the item that ends last asks for the close itself.
    await context.runner.drain();

    expect(settleJob(context.jobs)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, completedAt: new Date(START) });
  });
});
