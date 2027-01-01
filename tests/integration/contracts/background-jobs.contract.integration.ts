/**
 * The background job table's contract: the same cases against PrismaBackgroundJobRepository and
 * the in-memory fake the runner and queue tests use (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import { keptItemErrorsIn } from '../../support/kept-item-errors';
import type { BackgroundJobDelivery, BackgroundJobRepository } from '@poolmaster/shared/db';
import { JobStartedAs, BackgroundJobStatus, BackgroundJobType, JobErrorType, keptItemErrors, type BackgroundJobItemError, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { inMemoryBackgroundJobs, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { asWriteRouteCalls, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const MINUTE = 60_000;
/** The cases' clock: every time is set explicitly, so neither the database's clock nor the fake's decides. */
const NOW = new Date('2031-03-01T12:00:00.000Z');
const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

/** One failed item, as a job's result keeps it. */
const ITEM: BackgroundJobItemError = { name: 'season', subjectId: 'season-1', errorType: JobErrorType.PROVIDER_ERROR, error: 'The provider did not answer' };

interface JobState {
  status: string;
  attempts: number;
  runAt: Date;
  lastError: string | null;
  errorType: string | null;
  completedAt: Date | null;
  itemErrorCount: number;
  changedCount: number | null;
  result: unknown;
}

interface JobsWorld {
  jobs: BackgroundJobRepository;
  /** The delivery port (#4552): what only the job runner is handed. */
  delivery: BackgroundJobDelivery;
  /** The stored job's state, or null when it is gone: read beside the port, never through it. */
  state: (id: string) => Promise<JobState | null>;
  /** A user who may close a failed job: a stored one in Postgres, where the closer is a foreign key. */
  closer: string;
}

function request(overrides: Partial<BackgroundJobRequest> = {}): BackgroundJobRequest {
  return {
    type: BackgroundJobType.SYNC_EVENT_FIELD,
    payload: { sportEventId: randomUUID() },
    runAt: minutesFromNow(-5),
    start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
    ...overrides,
  };
}

/** Queues one job and answers its id. */
async function queued(jobs: BackgroundJobRepository, overrides: Partial<BackgroundJobRequest> = {}): Promise<string> {
  return (await jobs.enqueueReturning(request(overrides))).id;
}

/** Queues one job due now and claims it: the claim a mark is fenced to. */
async function claimed({ jobs, delivery }: Pick<JobsWorld, 'jobs' | 'delivery'>, overrides: Partial<BackgroundJobRequest> = {}) {
  await queued(jobs, overrides);
  const [claim] = await delivery.claimDue({ now: NOW, limit: 1, leaseUntil: minutesFromNow(10) });
  return expectDefined(claim);
}

describeRepositoryContract<JobsWorld>(
  'BackgroundJobRepository',
  {
    postgres: async () => {
      await getPrisma().backgroundJob.deleteMany();
      return {
        jobs: asWriteRouteCalls(integrationOwners().jobQueue.backgroundJobs),
        delivery: asWriteRouteCalls(integrationOwners().jobQueue.jobDelivery),
        state: async (id) => getPrisma().backgroundJob.findUnique({
          where: { id },
          select: { status: true, attempts: true, runAt: true, lastError: true, errorType: true, completedAt: true, itemErrorCount: true, changedCount: true, result: true },
        }),
        closer: (await createTestUser()).user.id,
      };
    },
    inMemory: () => {
      const jobs = inMemoryBackgroundJobs(() => NOW);
      return {
        jobs,
        delivery: jobs,
        state: async (id) => {
          const row = jobs.rows.find((candidate) => candidate.id === id);
          return row ? {
            status: row.status,
            attempts: row.attempts,
            runAt: row.runAt,
            lastError: row.lastError ?? null,
            errorType: row.errorType ?? null,
            completedAt: row.completedAt ?? null,
            itemErrorCount: row.itemErrorCount,
            changedCount: row.changedCount ?? null,
            result: row.result ?? null,
          } : null;
        },
        closer: randomUUID(),
      };
    },
  },
  (world) => {
    describe('BackgroundJobRepository.enqueueAll', () => {
      it('writes no second job while one waiting for its first try holds the dedupe key, and writes one once that job is claimed', async () => {
        const { jobs, delivery } = world();
        expect(await jobs.enqueueAll([request({ dedupeKey: 'contract-enqueue' })])).toBe(1);
        expect(await jobs.enqueueAll([request({ dedupeKey: 'contract-enqueue' })])).toBe(0);
        await delivery.claimDue({ now: NOW, limit: 5, leaseUntil: minutesFromNow(10) });
        expect(await jobs.enqueueAll([request({ dedupeKey: 'contract-enqueue' })])).toBe(1);
      });

      it('counts only the jobs it wrote, leaving out one whose dedupe key a waiting job holds', async () => {
        const { jobs } = world();
        await jobs.enqueueAll([request({ dedupeKey: 'contract-all-held' })]);
        expect(await jobs.enqueueAll([request({ dedupeKey: 'contract-all-held' }), request({ dedupeKey: 'contract-all-free' }), request()])).toBe(2);
      });
    });

    describe('BackgroundJobRepository.enqueueReturning', () => {
      it('answers the waiting job that holds the dedupe key instead of writing another', async () => {
        const { jobs } = world();
        const first = await jobs.enqueueReturning(request({ dedupeKey: 'contract-returning' }));
        const second = await jobs.enqueueReturning(request({ dedupeKey: 'contract-returning' }));
        expect(second.id).toBe(first.id);
      });
    });

    describe('BackgroundJobRepository.hasDueProviderSync', () => {
      it('finds a queued provider sync once it is due, of any provider, and not one due later or a job that is no provider sync', async () => {
        const { jobs } = world();
        await queued(jobs, { type: BackgroundJobType.SYNC_EVENT_FIELD, runAt: minutesFromNow(30) });
        await queued(jobs, { type: BackgroundJobType.RECHECK_ALL_REMINDERS, payload: {} });
        expect(await jobs.hasDueProviderSync(NOW)).toBe(false);
        expect(await jobs.hasDueProviderSync(minutesFromNow(30))).toBe(true);
      });

      it('does not count a running provider sync, only a queued one', async () => {
        const { jobs } = world();
        await claimed(world(), {});
        expect(await jobs.hasDueProviderSync(NOW)).toBe(false);
      });
    });

    describe('BackgroundJobRepository.hasActiveJob', () => {
      it('finds the event\'s running job and its queued one once due, not another event\'s, another type\'s or one queued for later', async () => {
        const { jobs } = world();
        const running = randomUUID();
        const later = randomUUID();
        await claimed(world(), { sportEventId: running });
        await queued(jobs, { sportEventId: later, runAt: minutesFromNow(30) });
        await queued(jobs, { sportEventId: randomUUID() });
        await queued(jobs, { sportEventId: later, type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: {} });
        const ask = (sportEventId: string, at: Date = NOW) => jobs.hasActiveJob({ type: BackgroundJobType.SYNC_EVENT_FIELD, sportEventId, now: at });
        expect(await ask(running)).toBe(true);
        expect(await ask(later)).toBe(false);
        expect(await ask(later, minutesFromNow(30))).toBe(true);
      });

      it('does not count the event\'s finished job', async () => {
        const { jobs, delivery } = world();
        const sportEventId = randomUUID();
        const claim = await claimed(world(), { sportEventId });
        await delivery.markSucceeded(claim, NOW, { changedCount: 0 });
        expect(await jobs.hasActiveJob({ type: BackgroundJobType.SYNC_EVENT_FIELD, sportEventId, now: NOW })).toBe(false);
      });
    });

    describe('BackgroundJobRepository.queuedRunAtOf', () => {
      it('[leaves-others] answers when the job waiting under each key is due, never another key\'s, and none once that job was claimed', async () => {
        const { jobs, delivery } = world();
        const key = `slot:${randomUUID()}`;
        const other = `slot:${randomUUID()}`;
        const notAsked = `slot:${randomUUID()}`;
        await queued(jobs, { dedupeKey: key, runAt: minutesFromNow(-1) });
        await queued(jobs, { dedupeKey: other, runAt: minutesFromNow(5) });
        await queued(jobs, { dedupeKey: notAsked, runAt: minutesFromNow(-2) });
        // A later request under the same key joins the waiting job, so its time stays.
        await queued(jobs, { dedupeKey: key, runAt: minutesFromNow(30) });

        expect(Object.fromEntries(await jobs.queuedRunAtOf([key, other, `slot:${randomUUID()}`]))).toEqual({ [key]: minutesFromNow(-1), [other]: minutesFromNow(5) });
        expect((await jobs.queuedRunAtOf([])).size).toBe(0);
        await delivery.claimDue({ now: NOW, limit: 10, leaseUntil: minutesFromNow(10) });
        expect(Object.fromEntries(await jobs.queuedRunAtOf([key, other]))).toEqual({ [other]: minutesFromNow(5) });
      });
    });

    describe('BackgroundJobRepository.claimDue', () => {
      it('[leaves-others] claims due queued jobs earliest first up to the limit, and one whose lease ended, never one queued for later or still leased', async () => {
        const { jobs, delivery, state } = world();
        const leased = await claimed(world(), { runAt: minutesFromNow(-60) });
        await delivery.renewLease(leased, minutesFromNow(1));
        const second = await queued(jobs, { runAt: minutesFromNow(-10) });
        const first = await queued(jobs, { runAt: minutesFromNow(-20) });
        const later = await queued(jobs, { runAt: minutesFromNow(30) });
        const third = await queued(jobs, { runAt: minutesFromNow(-1) });

        const claims = await delivery.claimDue({ now: NOW, limit: 2, leaseUntil: minutesFromNow(10) });
        expect(claims.map((job) => job.id)).toEqual([first, second]);
        expect(claims.map((job) => [job.status, job.attempts])).toEqual([[BackgroundJobStatus.RUNNING, 1], [BackgroundJobStatus.RUNNING, 1]]);
        expect((await delivery.claimDue({ now: NOW, limit: 5, leaseUntil: minutesFromNow(10) })).map((job) => job.id)).toEqual([third]);
        expect((await state(later))?.status).toBe(BackgroundJobStatus.QUEUED);
        expect((await delivery.claimDue({ now: minutesFromNow(2), limit: 5, leaseUntil: minutesFromNow(10) })).map((job) => [job.id, job.attempts])).toEqual([[leased.id, 2]]);
      });
    });

    describe('BackgroundJobRepository.markSucceeded', () => {
      it('ends the try succeeded with no item error count', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        await delivery.markSucceeded(claim, NOW, { changedCount: 3 });
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, itemErrorCount: 0, changedCount: 3 });
      });

      it('writes only on the claim of the try that runs: a late mark of an older attempt changes nothing', async () => {
        const { delivery, state } = world();
        const stale = await claimed(world());
        const [current] = await delivery.claimDue({ now: minutesFromNow(11), limit: 1, leaseUntil: minutesFromNow(20) });
        expect(await delivery.markSucceeded(stale, NOW, { changedCount: 1 })).toBe(false);
        expect((await state(stale.id))?.status).toBe(BackgroundJobStatus.RUNNING);
        expect(await delivery.markSucceeded(expectDefined(current), NOW, { changedCount: 1 })).toBe(true);
        expect(await state(stale.id)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, completedAt: NOW });
      });

      it('leaves another running job alone', async () => {
        const { delivery, state } = world();
        const mine = await claimed(world());
        const other = await claimed(world());
        await delivery.markSucceeded(mine, NOW, { changedCount: 1 });
        expect((await state(other.id))?.status).toBe(BackgroundJobStatus.RUNNING);
      });
    });

    describe('BackgroundJobRepository.markCompletedWithItemErrors', () => {
      const outcome = { changedCount: 2, result: { syncRunId: 'run-1', ...keptItemErrors([ITEM]) }, itemErrorCount: 1 };

      it('ends the running try completed with item errors, keeping its count, what it changed and its result, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const stale = await claimed(world());
        const [current] = await delivery.claimDue({ now: minutesFromNow(11), limit: 1, leaseUntil: minutesFromNow(20) });
        expect(await delivery.markCompletedWithItemErrors(stale, NOW, outcome)).toBe(false);
        expect(await state(stale.id)).toMatchObject({ status: BackgroundJobStatus.RUNNING, itemErrorCount: 0 });
        expect(await delivery.markCompletedWithItemErrors(expectDefined(current), NOW, outcome)).toBe(true);
        const ended = await state(stale.id);
        expect(ended).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, completedAt: NOW, itemErrorCount: 1, changedCount: 2, lastError: null, errorType: null });
        expect(keptItemErrorsIn(ended?.result)).toEqual({ count: 1, items: [ITEM] });
      });

      it('[leaves-others] leaves another running job alone, and is final: the job is not claimed, requeued, closed or ended again', async () => {
        const { jobs, delivery, state, closer } = world();
        const mine = await claimed(world());
        const other = await claimed(world());
        await delivery.markCompletedWithItemErrors(mine, NOW, outcome);

        expect(await state(other.id)).toMatchObject({ status: BackgroundJobStatus.RUNNING, itemErrorCount: 0 });
        expect((await delivery.claimDue({ now: minutesFromNow(600), limit: 5, leaseUntil: minutesFromNow(610) })).map((job) => job.id)).toEqual([other.id]);
        expect((await jobs.requeueFailed(mine.id, NOW)).outcome).toBe('NOT_FAILED');
        expect((await jobs.closeFailed(mine.id, { closedByUserId: closer, now: NOW })).outcome).toBe('NOT_FAILED');
        expect(await delivery.markSucceeded(mine, NOW, { changedCount: 0 })).toBe(false);
        expect(await delivery.markFailed(mine, { error: 'late', errorType: JobErrorType.OTHER, completedAt: NOW })).toBe(false);
        expect(await state(mine.id)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 });
      });
    });

    describe('BackgroundJobRepository.renewLease', () => {
      it('holds the claim of the running try, and refuses one whose attempt was claimed again', async () => {
        const { delivery } = world();
        const stale = await claimed(world());
        const [current] = await delivery.claimDue({ now: minutesFromNow(11), limit: 1, leaseUntil: minutesFromNow(20) });
        expect(await delivery.renewLease(stale, minutesFromNow(30))).toBe(false);
        expect(await delivery.renewLease(expectDefined(current), minutesFromNow(30))).toBe(true);
        expect(await delivery.claimDue({ now: minutesFromNow(25), limit: 5, leaseUntil: minutesFromNow(40) })).toEqual([]);
      });
    });

    describe('BackgroundJobRepository.markRetry', () => {
      it('puts the running try back in the queue at its run time with its error, and refuses a finished job', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        expect(await delivery.markRetry(claim, { runAt: minutesFromNow(5), error: 'boom', errorType: JobErrorType.TIMEOUT })).toBe(true);
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, runAt: minutesFromNow(5), lastError: 'boom', errorType: JobErrorType.TIMEOUT });
        expect(await delivery.markRetry(claim, { runAt: minutesFromNow(6), error: 'again', errorType: JobErrorType.TIMEOUT })).toBe(false);
      });
    });

    describe('BackgroundJobRepository.markDeferred', () => {
      it('hands the attempt back with the try\'s error, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        expect(await delivery.markDeferred(claim, { runAt: minutesFromNow(5), error: 'rate limited', errorType: JobErrorType.RATE_LIMITED })).toBe(true);
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0, lastError: 'rate limited', errorType: JobErrorType.RATE_LIMITED });
        expect(await delivery.markDeferred(claim, { runAt: minutesFromNow(5), error: 'x', errorType: JobErrorType.RATE_LIMITED })).toBe(false);
      });
    });

    describe('BackgroundJobRepository.markWaiting', () => {
      it('hands the attempt back with no error, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        await delivery.markRetry(claim, { runAt: NOW, error: 'first', errorType: JobErrorType.TIMEOUT });
        const [again] = await delivery.claimDue({ now: NOW, limit: 1, leaseUntil: minutesFromNow(10) });
        expect(await delivery.markWaiting(expectDefined(again), { runAt: minutesFromNow(5) })).toBe(true);
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, lastError: null, errorType: null });
        expect(await delivery.markWaiting(expectDefined(again), { runAt: minutesFromNow(5) })).toBe(false);
      });
    });

    describe('BackgroundJobRepository.markFailed', () => {
      it('fails the running try for good, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        expect(await delivery.markFailed(claim, { error: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: NOW })).toBe(true);
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.FAILED, lastError: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: NOW });
        expect(await delivery.markFailed(claim, { error: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: NOW })).toBe(false);
      });

      it('keeps the items of a try not one of which was done, and their count, and no count for a try that failed whole', async () => {
        const { delivery, state } = world();
        const ofItems = await claimed(world());
        const whole = await claimed(world());
        await delivery.markFailed(ofItems, { error: 'Not one item was done', errorType: JobErrorType.NO_ITEM_DONE, completedAt: NOW, result: keptItemErrors([ITEM, ITEM]), itemErrorCount: 2 });
        await delivery.markFailed(whole, { error: 'down', errorType: JobErrorType.PROVIDER_ERROR, completedAt: NOW });

        const failed = await state(ofItems.id);
        expect(failed).toMatchObject({ status: BackgroundJobStatus.FAILED, errorType: JobErrorType.NO_ITEM_DONE, itemErrorCount: 2 });
        expect(keptItemErrorsIn(failed?.result)).toEqual({ count: 2, items: [ITEM, ITEM] });
        expect(await state(whole.id)).toMatchObject({ status: BackgroundJobStatus.FAILED, itemErrorCount: 0, result: null });
      });
    });

    describe('BackgroundJobRepository.requeueFailed', () => {
      it('[leaves-others] requeues a failed job once with its attempts reset, answers NOT_FAILED for a job in another status and NOT_FOUND for no job', async () => {
        const { jobs, delivery, state } = world();
        const failed = await claimed(world());
        await delivery.markFailed(failed, { error: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: NOW });
        const waiting = await queued(jobs, { runAt: minutesFromNow(30) });

        const requeue = await jobs.requeueFailed(failed.id, minutesFromNow(1));
        expect(requeue.outcome).toBe('REQUEUED');
        expect(await state(failed.id)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0, runAt: minutesFromNow(1), completedAt: null });
        expect((await jobs.requeueFailed(failed.id, minutesFromNow(2))).outcome).toBe('NOT_FAILED');
        expect((await jobs.requeueFailed(waiting, NOW)).outcome).toBe('NOT_FAILED');
        expect(await state(waiting)).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: minutesFromNow(30) });
        expect((await jobs.requeueFailed(randomUUID(), NOW)).outcome).toBe('NOT_FOUND');
      });
    });

    describe('BackgroundJobRepository.closeFailed', () => {
      it('[leaves-others] closes a failed job once, keeping when it failed, answers NOT_FAILED for a job in another status and NOT_FOUND for no job', async () => {
        const { jobs, delivery, state, closer } = world();
        const failed = await claimed(world());
        await delivery.markFailed(failed, { error: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: NOW });
        const waiting = await queued(jobs, { runAt: minutesFromNow(30) });

        const close = await jobs.closeFailed(failed.id, { closedByUserId: closer, now: minutesFromNow(1) });
        expect(close.outcome === 'CLOSED' ? [close.job.status, close.job.closedAt] : close.outcome).toEqual([BackgroundJobStatus.CLOSED, minutesFromNow(1)]);
        expect(await state(failed.id)).toMatchObject({ status: BackgroundJobStatus.CLOSED, lastError: 'bad', completedAt: NOW });
        expect((await jobs.closeFailed(failed.id, { closedByUserId: closer, now: minutesFromNow(2) })).outcome).toBe('NOT_FAILED');
        expect((await jobs.closeFailed(waiting, { closedByUserId: closer, now: NOW })).outcome).toBe('NOT_FAILED');
        expect(await state(waiting)).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: minutesFromNow(30) });
        expect((await jobs.closeFailed(randomUUID(), { closedByUserId: closer, now: NOW })).outcome).toBe('NOT_FOUND');
      });
    });

    describe('BackgroundJobRepository.deleteClaimed', () => {
      it('[leaves-others] deletes the job its running try claimed and nothing else, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const stale = await claimed(world());
        const other = await claimed(world());
        expect(await delivery.deleteClaimed({ id: stale.id, attempts: stale.attempts + 1 })).toBe(false);
        expect(await delivery.deleteClaimed(stale)).toBe(true);
        expect(await state(stale.id)).toBeNull();
        expect(await state(other.id)).not.toBeNull();
      });
    });

    describe('BackgroundJobRepository.deleteBatchCompletedBefore', () => {
      it('[leaves-others] deletes the earliest-completed jobs of the status before the cutoff up to the limit, and leaves later, other-status and unfinished jobs', async () => {
        const { jobs, delivery, state } = world();
        const finish = async (completedAt: Date, failed = false, withItemErrors = false) => {
          const claim = await claimed(world());
          if (withItemErrors) await delivery.markCompletedWithItemErrors(claim, completedAt, { changedCount: 1, result: keptItemErrors([ITEM]), itemErrorCount: 1 });
          else if (failed) await delivery.markFailed(claim, { error: 'x', errorType: JobErrorType.OTHER, completedAt });
          else await delivery.markSucceeded(claim, completedAt, { changedCount: 0 });
          return claim.id;
        };
        const newer = await finish(minutesFromNow(-100));
        const oldest = await finish(minutesFromNow(-300));
        const afterCutoff = await finish(minutesFromNow(-10));
        const failed = await finish(minutesFromNow(-400), true);
        const older = await finish(minutesFromNow(-200));
        const waiting = await queued(jobs, { runAt: minutesFromNow(30) });
        const withItemErrors = await finish(minutesFromNow(-350), false, true);

        expect(await jobs.deleteBatchCompletedBefore(BackgroundJobStatus.SUCCEEDED, minutesFromNow(-50), 2)).toBe(2);
        expect(await state(oldest)).toBeNull();
        expect(await state(older)).toBeNull();
        for (const kept of [newer, afterCutoff, failed, waiting, withItemErrors]) expect(await state(kept)).not.toBeNull();
        // A job that completed with item errors goes by the same age, asked for by its own status.
        expect(await jobs.deleteBatchCompletedBefore(BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, minutesFromNow(-50), 2)).toBe(1);
        expect(await state(withItemErrors)).toBeNull();
        for (const kept of [newer, afterCutoff, failed, waiting]) expect(await state(kept)).not.toBeNull();
      });
    });
  },
);
