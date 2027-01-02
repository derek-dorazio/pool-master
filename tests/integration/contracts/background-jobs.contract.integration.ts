/**
 * The background job table's contract: the same cases against PrismaBackgroundJobRepository and
 * the in-memory fake the runner and queue tests use (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import { keptItemErrorsIn } from '../../support/kept-item-errors';
import type { BackgroundJobDelivery, BackgroundJobRepository, ClaimedJobItem } from '@poolmaster/shared/db';
import { JobStartedAs, BackgroundJobStatus, BackgroundJobStep, BackgroundJobSubjectKind, BackgroundJobType, JobErrorType, JobItemStatus, keptItemErrors, type BackgroundJobItemError, type BackgroundJobRequest, type JobItemRequest } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { inMemoryBackgroundJobs, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { asWriteRouteCalls, jobDeliveryCalls, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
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
  /** The stored job's step, item count and lease (#4552): read beside the port, never through it. */
  step: (id: string) => Promise<{ status: string; step: string | null; itemCount: number | null; attempts: number; leased: boolean } | null>;
  /** The stored items of a job, in the order listed. */
  itemsOf: (jobId: string) => Promise<ItemState[]>;
}

interface ItemState {
  name: string;
  subjectId: string | null;
  status: string;
  attempts: number;
  runAt: Date;
  leased: boolean;
  completedAt: Date | null;
  changedCount: number | null;
  errorType: string | null;
  lastError: string | null;
}

/** A job whose type has claimed items: a slot's settle. */
const withItems = (): Partial<BackgroundJobRequest> => ({ type: BackgroundJobType.SETTLE_SLOT_CONTESTS, payload: { seasonSlotId: randomUUID(), settleAt: NOW.toISOString() } });

/** `count` items, each about a contest of its own. */
const itemsNamed = (...names: string[]): JobItemRequest[] => names.map((name) => ({ subject: { kind: BackgroundJobSubjectKind.CONTEST, id: randomUUID() }, name }));

/** A job with items queued, claimed and listed: it waits on its items. Answers its id. */
async function listed(world: Pick<JobsWorld, 'jobs' | 'delivery'>, items: readonly JobItemRequest[], at: Date = NOW): Promise<string> {
  const claim = await claimed(world, withItems());
  expect(await world.delivery.markListed(claim, items, at)).toBe(true);
  return claim.id;
}

/** Claims every due item at `at`, leased for ten minutes from it. */
const claimItems = (delivery: BackgroundJobDelivery, at: Date = NOW, limit = 50): Promise<ClaimedJobItem[]> =>
  delivery.items.claimDue({ now: at, limit, leaseUntil: new Date(at.getTime() + 10 * MINUTE) });

/** The claimed item of that name. */
const named = (claims: readonly ClaimedJobItem[], name: string) => expectDefined(claims.find((claim) => claim.item.name === name)).item;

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
        delivery: jobDeliveryCalls(),
        state: async (id) => getPrisma().backgroundJob.findUnique({
          where: { id },
          select: { status: true, attempts: true, runAt: true, lastError: true, errorType: true, completedAt: true, itemErrorCount: true, changedCount: true, result: true },
        }),
        closer: (await createTestUser()).user.id,
        step: async (id) => {
          const row = await getPrisma().backgroundJob.findUnique({ where: { id }, select: { status: true, step: true, itemCount: true, attempts: true, leaseUntil: true } });
          return row ? { status: row.status, step: row.step, itemCount: row.itemCount, attempts: row.attempts, leased: row.leaseUntil !== null } : null;
        },
        itemsOf: async (jobId) => (await getPrisma().jobItem.findMany({ where: { jobId }, orderBy: [{ createdAt: 'asc' }, { name: 'asc' }] })).map((row) => ({
          name: row.name,
          subjectId: row.subjectId,
          status: row.status,
          attempts: row.attempts,
          runAt: row.runAt,
          leased: row.leaseUntil !== null,
          completedAt: row.completedAt,
          changedCount: row.changedCount,
          errorType: row.errorType,
          lastError: row.lastError,
        })),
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
        step: async (id) => {
          const row = jobs.rows.find((candidate) => candidate.id === id);
          return row ? { status: row.status, step: row.step ?? null, itemCount: row.itemCount ?? null, attempts: row.attempts, leased: row.leaseUntil !== undefined } : null;
        },
        itemsOf: async (jobId) => jobs.itemRows.filter((item) => item.jobId === jobId).sort((a, b) => a.name.localeCompare(b.name)).map((row) => ({
          name: row.name,
          subjectId: row.subject.id ?? null,
          status: row.status,
          attempts: row.attempts,
          runAt: row.runAt,
          leased: row.leaseUntil !== undefined,
          completedAt: row.completedAt ?? null,
          changedCount: row.changedCount ?? null,
          errorType: row.errorType ?? null,
          lastError: row.lastError ?? null,
        })),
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
        await queued(jobs, { type: BackgroundJobType.RECHECK_REMINDERS, payload: { of: 'ALL_CONTESTS' } });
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

    describe('BackgroundJobDelivery.claimDue', () => {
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

    describe('BackgroundJobDelivery.markSucceeded', () => {
      it('ends the try succeeded with no item error count', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        await delivery.markSucceeded(claim, NOW, { changedCount: 3 });
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, itemErrorCount: 0, changedCount: 3 });
      });

      it('[plain] PrismaBackgroundJobRepository.markClaimed writes only on the claim of the try that runs: a late mark of an older attempt changes nothing', async () => {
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

    describe('BackgroundJobDelivery.markCompletedWithItemErrors', () => {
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

      it('[leaves-others] leaves another running job alone, and the job is not claimed, requeued whole or ended again', async () => {
        const { jobs, delivery, state } = world();
        const mine = await claimed(world());
        const other = await claimed(world());
        await delivery.markCompletedWithItemErrors(mine, NOW, outcome);

        expect(await state(other.id)).toMatchObject({ status: BackgroundJobStatus.RUNNING, itemErrorCount: 0 });
        expect((await delivery.claimDue({ now: minutesFromNow(600), limit: 5, leaseUntil: minutesFromNow(610) })).map((job) => job.id)).toEqual([other.id]);
        expect((await jobs.requeueFailed(mine.id, NOW)).outcome).toBe('NOT_FAILED');
        expect(await delivery.markSucceeded(mine, NOW, { changedCount: 0 })).toBe(false);
        expect(await delivery.markFailed(mine, { error: 'late', errorType: JobErrorType.OTHER, completedAt: NOW })).toBe(false);
        expect(await state(mine.id)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 });
      });
    });

    describe('TryDelivery.renewLease, of a job\'s try', () => {
      it('holds the claim of the running try, and refuses one whose attempt was claimed again', async () => {
        const { delivery } = world();
        const stale = await claimed(world());
        const [current] = await delivery.claimDue({ now: minutesFromNow(11), limit: 1, leaseUntil: minutesFromNow(20) });
        expect(await delivery.renewLease(stale, minutesFromNow(30))).toBe(false);
        expect(await delivery.renewLease(expectDefined(current), minutesFromNow(30))).toBe(true);
        expect(await delivery.claimDue({ now: minutesFromNow(25), limit: 5, leaseUntil: minutesFromNow(40) })).toEqual([]);
      });
    });

    describe('TryDelivery.markRetry, of a job\'s try', () => {
      it('puts the running try back in the queue at its run time with its error, and refuses a finished job', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        expect(await delivery.markRetry(claim, { runAt: minutesFromNow(5), error: 'boom', errorType: JobErrorType.TIMEOUT })).toBe(true);
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, runAt: minutesFromNow(5), lastError: 'boom', errorType: JobErrorType.TIMEOUT });
        expect(await delivery.markRetry(claim, { runAt: minutesFromNow(6), error: 'again', errorType: JobErrorType.TIMEOUT })).toBe(false);
      });
    });

    describe('TryDelivery.markDeferred, of a job\'s try', () => {
      it('hands the attempt back with the try\'s error, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const claim = await claimed(world());
        expect(await delivery.markDeferred(claim, { runAt: minutesFromNow(5), error: 'rate limited', errorType: JobErrorType.RATE_LIMITED })).toBe(true);
        expect(await state(claim.id)).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0, lastError: 'rate limited', errorType: JobErrorType.RATE_LIMITED });
        expect(await delivery.markDeferred(claim, { runAt: minutesFromNow(5), error: 'x', errorType: JobErrorType.RATE_LIMITED })).toBe(false);
      });
    });

    describe('TryDelivery.markWaiting, of a job\'s try', () => {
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

    describe('BackgroundJobDelivery.markFailed', () => {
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

    describe('a root admin\'s retry of a job\'s failed items (#4495)', () => {
      const LATER = minutesFromNow(5);

      /** A job whose items ended, `done` of them done and `failed` of them failed, closed by that rule. */
      async function ended(done: readonly string[], failed: readonly string[]) {
        const { jobs, delivery } = world();
        const jobId = await listed({ jobs, delivery }, itemsNamed(...done, ...failed));
        const claims = (await claimItems(delivery)).filter((claim) => claim.job.id === jobId);
        for (const name of done) await delivery.items.markSucceeded(named(claims, name), NOW, { changedCount: 1 });
        for (const name of failed) await delivery.items.markFailed(named(claims, name), { error: 'No standings', errorType: JobErrorType.BAD_DATA, completedAt: NOW });
        const close = expectDefined((await delivery.claimDue({ now: NOW, limit: 5, leaseUntil: minutesFromNow(10) })).find((job) => job.id === jobId));
        if (failed.length === 0) await delivery.markSucceeded(close, NOW, { changedCount: done.length });
        else if (done.length === 0) await delivery.markFailed(close, { error: 'Not one item was done', errorType: JobErrorType.NO_ITEM_DONE, completedAt: NOW, itemErrorCount: failed.length });
        else await delivery.markCompletedWithItemErrors(close, NOW, { changedCount: done.length, itemErrorCount: failed.length });
        return { jobId, close, item: (name: string) => named(claims, name) };
      }
      /** The stored items as name, status, tries and finish. */
      const stood = async (jobId: string) => (await world().itemsOf(jobId)).map((item) => [item.name, item.status, item.attempts, item.completedAt]);

      it('[leaves-others] BackgroundJobRepository.requeueFailedItems (PrismaBackgroundJobRepository.waitOnItemsAgain, PrismaJobItemRepository.requeueFailedOf) queues each failed item again with its tries reset and puts its job back to waiting on them, keeping the done item and another job\'s failed item as they were, and a second retry writes nothing more', async () => {
        const { jobs, state, step, itemsOf } = world();
        const other = await ended(['Other done'], ['Other failed']);
        const { jobId } = await ended(['Alpha pool'], ['Bravo pool', 'Charlie pool']);

        const retry = await jobs.requeueFailedItems(jobId, LATER);

        expect(retry).toMatchObject({ outcome: 'REQUEUED', itemsToRun: 2, job: { id: jobId, status: BackgroundJobStatus.RUNNING, itemErrorCount: 0 } });
        expect(await state(jobId)).toMatchObject({ status: BackgroundJobStatus.RUNNING, itemErrorCount: 0, completedAt: null });
        expect(await step(jobId)).toEqual({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS, itemCount: 3, attempts: 0, leased: false });
        expect(await stood(jobId)).toEqual([
          ['Alpha pool', JobItemStatus.SUCCEEDED, 1, NOW], ['Bravo pool', JobItemStatus.QUEUED, 0, null], ['Charlie pool', JobItemStatus.QUEUED, 0, null],
        ]);
        expect((await itemsOf(jobId)).filter((item) => item.status === JobItemStatus.QUEUED).map((item) => item.runAt)).toEqual([LATER, LATER]);
        expect(await jobs.requeueFailedItems(jobId, minutesFromNow(6))).toEqual({ outcome: 'NO_FAILED_ITEMS' });
        expect((await jobs.requeueFailed(jobId, minutesFromNow(6))).outcome).toBe('NOT_FAILED');
        expect((await itemsOf(jobId)).filter((item) => item.status === JobItemStatus.QUEUED).map((item) => item.runAt)).toEqual([LATER, LATER]);
        expect(await stood(other.jobId)).toEqual([['Other done', JobItemStatus.SUCCEEDED, 1, NOW], ['Other failed', JobItemStatus.FAILED, 1, NOW]]);
        expect(await state(other.jobId)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS });
      });

      it('BackgroundJobRepository.requeueFailedItems retries a job that failed with not one item done, and the job then closes again by how its items stand, once', async () => {
        const { jobs, delivery, state } = world();
        const { jobId } = await ended([], ['Alpha pool']);
        expect(await jobs.requeueFailedItems(jobId, LATER)).toMatchObject({ outcome: 'REQUEUED', itemsToRun: 1 });
        expect(await delivery.claimDue({ now: LATER, limit: 5, leaseUntil: minutesFromNow(15) })).toEqual([]);

        const [again] = await claimItems(delivery, LATER);
        expect(expectDefined(again).item).toMatchObject({ name: 'Alpha pool', attempts: 1 });
        expect(await delivery.items.markSucceeded(expectDefined(again).item, LATER, { changedCount: 1 })).toBe(true);
        const [close] = await delivery.claimDue({ now: LATER, limit: 5, leaseUntil: minutesFromNow(15) });

        expect(expectDefined(close)).toMatchObject({ id: jobId, step: BackgroundJobStep.CLOSE, attempts: 1 });
        expect(await delivery.markSucceeded(expectDefined(close), LATER, { changedCount: 1 })).toBe(true);
        expect(await state(jobId)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, completedAt: LATER, itemErrorCount: 0, lastError: null });
      });

      it('BackgroundJobRepository.requeueFailedItems writes nothing for a job whose items are all done, a job with no items, one closed and one that does not exist', async () => {
        const { jobs, delivery, closer } = world();
        const done = await ended(['Alpha pool'], []);
        const closed = await ended(['Alpha pool'], ['Bravo pool']);
        expect((await jobs.closeFailed(closed.jobId, { closedByUserId: closer, now: LATER })).outcome).toBe('CLOSED');
        const plain = await claimed({ jobs, delivery });
        await delivery.markFailed(plain, { error: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: NOW });

        for (const id of [done.jobId, closed.jobId, plain.id, randomUUID()]) expect(await jobs.requeueFailedItems(id, LATER)).toEqual({ outcome: 'NO_FAILED_ITEMS' });
        expect(await stood(closed.jobId)).toEqual([['Alpha pool', JobItemStatus.SUCCEEDED, 1, NOW], ['Bravo pool', JobItemStatus.FAILED, 1, NOW]]);
      });

      it('[step] BackgroundJobDelivery refuses every mark of a close and of an item\'s try from before a retry, though the try after it carries the same step and attempt number', async () => {
        const { jobs, delivery, state } = world();
        const { jobId, close, item } = await ended(['Alpha pool'], ['Bravo pool']);
        await jobs.requeueFailedItems(jobId, LATER);
        const [again] = await claimItems(delivery, LATER);
        const stale = item('Bravo pool');
        expect([stale.attempts, expectDefined(again).item.attempts]).toEqual([1, 1]);

        expect(await delivery.items.markFailed(stale, { error: 'stale', errorType: JobErrorType.OTHER, completedAt: LATER })).toBe(false);
        expect(await delivery.items.markRetry(stale, { runAt: LATER, error: 'stale', errorType: JobErrorType.OTHER })).toBe(false);
        expect(await delivery.items.markSucceeded(stale, LATER, { changedCount: 9 })).toBe(false);
        expect(await delivery.items.markSucceeded(expectDefined(again).item, LATER, { changedCount: 1 })).toBe(true);
        const [second] = await delivery.claimDue({ now: LATER, limit: 5, leaseUntil: minutesFromNow(15) });
        expect([close.step, close.attempts, expectDefined(second).step, expectDefined(second).attempts]).toEqual([BackgroundJobStep.CLOSE, 1, BackgroundJobStep.CLOSE, 1]);

        expect(await delivery.markFailed(close, { error: 'stale', errorType: JobErrorType.OTHER, completedAt: LATER })).toBe(false);
        expect(await delivery.markCompletedWithItemErrors(close, LATER, { changedCount: 1, itemErrorCount: 1 })).toBe(false);
        expect(await delivery.renewLease(close, minutesFromNow(60))).toBe(false);
        expect(await delivery.deleteClaimed(close)).toBe(false);
        expect(await state(jobId)).toMatchObject({ status: BackgroundJobStatus.RUNNING });
        expect(await delivery.markSucceeded(expectDefined(second), LATER, { changedCount: 2 })).toBe(true);
      });

      it.each([
        { kind: 'a plain job', type: undefined, step: null },
        { kind: 'a job\'s list', type: BackgroundJobType.SETTLE_SLOT_CONTESTS, step: BackgroundJobStep.LIST },
      ])('[step] BackgroundJobDelivery refuses every mark of a try of $kind from before it was run again whole, though the try after it carries the same attempt number', async ({ type, step }) => {
        const { jobs, delivery, state } = world();
        const stale = await claimed({ jobs, delivery }, type === undefined ? {} : { type });
        expect([stale.step ?? null, stale.attempts]).toEqual([step, 1]);
        // Its lease ends, the next try fails for good, and a root admin runs the job again.
        const [next] = await delivery.claimDue({ now: minutesFromNow(30), limit: 5, leaseUntil: minutesFromNow(40) });
        await delivery.markFailed(expectDefined(next), { error: 'bad', errorType: JobErrorType.BAD_DATA, completedAt: minutesFromNow(30) });
        await jobs.requeueFailed(stale.id, minutesFromNow(31));
        const [again] = await delivery.claimDue({ now: minutesFromNow(31), limit: 5, leaseUntil: minutesFromNow(45) });
        expect(expectDefined(again)).toMatchObject({ id: stale.id, attempts: 1 });

        expect(await delivery.markFailed(stale, { error: 'stale', errorType: JobErrorType.OTHER, completedAt: LATER })).toBe(false);
        expect(await delivery.markRetry(stale, { runAt: LATER, error: 'stale', errorType: JobErrorType.OTHER })).toBe(false);
        expect(await delivery.markSucceeded(stale, LATER, { changedCount: 9 })).toBe(false);
        expect(await delivery.markListed(stale, [], LATER)).toBe(false);
        expect(await delivery.renewLease(stale, minutesFromNow(60))).toBe(false);
        expect(await delivery.deleteClaimed(stale)).toBe(false);
        expect(await state(stale.id)).toMatchObject({ status: BackgroundJobStatus.RUNNING });
      });

      it('[leaves-others] BackgroundJobRepository.requeueFailedItem (PrismaJobItemRepository.requeueFailedOne) queues that one failed item again and leaves the job\'s other failed item failed, so the job ends again with it', async () => {
        const { jobs, delivery, step } = world();
        const { jobId, item } = await ended(['Alpha pool'], ['Bravo pool', 'Charlie pool']);

        expect(await jobs.requeueFailedItem({ jobId, itemId: item('Bravo pool').id }, LATER)).toMatchObject({ outcome: 'REQUEUED', itemsToRun: 1, job: { id: jobId, status: BackgroundJobStatus.RUNNING } });

        expect(await stood(jobId)).toEqual([
          ['Alpha pool', JobItemStatus.SUCCEEDED, 1, NOW], ['Bravo pool', JobItemStatus.QUEUED, 0, null], ['Charlie pool', JobItemStatus.FAILED, 1, NOW],
        ]);
        expect(await step(jobId)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS, leased: false });
        const claims = await claimItems(delivery, LATER);
        expect(claims.map((claim) => claim.item.name)).toEqual(['Bravo pool']);
        expect(await jobs.requeueFailedItem({ jobId, itemId: item('Charlie pool').id }, LATER)).toEqual({ outcome: 'NOT_FAILED' });
      });

      it('BackgroundJobRepository.requeueFailedItem answers NOT_FAILED for a done item and NOT_FOUND for an item of another job or none, writing nothing', async () => {
        const { jobs, step } = world();
        const { jobId, item } = await ended(['Alpha pool'], ['Bravo pool']);
        const other = await ended(['Other done'], ['Other failed']);

        expect(await jobs.requeueFailedItem({ jobId, itemId: item('Alpha pool').id }, LATER)).toEqual({ outcome: 'NOT_FAILED' });
        expect(await jobs.requeueFailedItem({ jobId, itemId: other.item('Other failed').id }, LATER)).toEqual({ outcome: 'NOT_FOUND' });
        expect(await jobs.requeueFailedItem({ jobId, itemId: randomUUID() }, LATER)).toEqual({ outcome: 'NOT_FOUND' });
        expect(await step(jobId)).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, step: BackgroundJobStep.CLOSE });
      });

      it('BackgroundJobRepository.closeFailed closes a job that ended with failed items, leaving its items as they ended', async () => {
        const { jobs, closer } = world();
        const { jobId } = await ended(['Alpha pool'], ['Bravo pool']);

        const close = await jobs.closeFailed(jobId, { closedByUserId: closer, now: LATER });

        expect(close).toMatchObject({ outcome: 'CLOSED', job: { status: BackgroundJobStatus.CLOSED, closedAt: LATER, itemErrorCount: 1 } });
        expect(await stood(jobId)).toEqual([['Alpha pool', JobItemStatus.SUCCEEDED, 1, NOW], ['Bravo pool', JobItemStatus.FAILED, 1, NOW]]);
      });

      it('BackgroundJobRepository.findJob answers the job by its id, and null when there is none', async () => {
        const { jobId } = await ended(['Alpha pool'], ['Bravo pool']);

        expect(await world().jobs.findJob(jobId)).toMatchObject({ id: jobId, status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemCount: 2, itemErrorCount: 1 });
        expect(await world().jobs.findJob(randomUUID())).toBeNull();
      });

      it('[counts] [leaves-others] BackgroundJobRepository.countItemsByStatus counts the job\'s own items in each status, and none of another job\'s', async () => {
        const { jobs } = world();
        await ended(['Other done'], ['Other failed']);
        const { jobId, item } = await ended(['Alpha pool', 'Delta pool'], ['Bravo pool', 'Charlie pool']);
        await jobs.requeueFailedItem({ jobId, itemId: item('Bravo pool').id }, LATER);

        expect(await jobs.countItemsByStatus(jobId)).toEqual({ QUEUED: 1, RUNNING: 0, SUCCEEDED: 2, FAILED: 1 });
        expect(await jobs.countItemsByStatus(randomUUID())).toEqual({ QUEUED: 0, RUNNING: 0, SUCCEEDED: 0, FAILED: 0 });
      });

      it('[statuses] [leaves-others] BackgroundJobRepository.findItems answers the job\'s items in the statuses asked for, failed first and each status by name, leaving its other items and another job\'s', async () => {
        const { jobs } = world();
        await ended(['Other done'], ['Other failed']);
        const { jobId, item } = await ended(['Alpha pool'], ['Delta pool', 'Charlie pool', 'Bravo pool']);
        await jobs.requeueFailedItem({ jobId, itemId: item('Bravo pool').id }, LATER);

        const notDone = await jobs.findItems(jobId, [JobItemStatus.QUEUED, JobItemStatus.RUNNING, JobItemStatus.FAILED]);

        expect(notDone.map((each) => [each.name, each.status])).toEqual([['Charlie pool', JobItemStatus.FAILED], ['Delta pool', JobItemStatus.FAILED], ['Bravo pool', JobItemStatus.QUEUED]]);
        expect(notDone[0]).toMatchObject({ jobId, subject: { kind: BackgroundJobSubjectKind.CONTEST }, errorType: JobErrorType.BAD_DATA, lastError: 'No standings', completedAt: NOW });
        expect((await jobs.findItems(jobId, [JobItemStatus.SUCCEEDED])).map((each) => [each.name, each.changedCount])).toEqual([['Alpha pool', 1]]);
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

    describe('BackgroundJobDelivery.deleteClaimed', () => {
      it('[plain] [leaves-others] deletes the job its running try claimed and nothing else, and refuses a stale claim', async () => {
        const { delivery, state } = world();
        const stale = await claimed(world());
        const other = await claimed(world());
        expect(await delivery.deleteClaimed({ id: stale.id, attempts: stale.attempts + 1 })).toBe(false);
        expect(await delivery.deleteClaimed(stale)).toBe(true);
        expect(await state(stale.id)).toBeNull();
        expect(await state(other.id)).not.toBeNull();
      });
    });

    describe('BackgroundJobRepository.findItemWaits (#4552)', () => {
      it('[waiting] [leaves-others] answers the earliest run time of a job whose open items are all queued for later, and leaves out a job with an item running, one with an item already due, one whose items have all ended, one with no items and a job not asked for', async () => {
        const { jobs, delivery } = world();
        // One job at a time lists and settles its items, so each claim below takes only that job's.
        const waiting = await listed({ jobs, delivery }, itemsNamed('Alpha pool', 'Bravo pool'));
        const held = await claimItems(delivery);
        await delivery.items.markWaiting(named(held, 'Alpha pool'), { runAt: minutesFromNow(30) });
        await delivery.items.markWaiting(named(held, 'Bravo pool'), { runAt: minutesFromNow(20) });
        const notAsked = await listed({ jobs, delivery }, itemsNamed('Other pool'));
        const [other] = await claimItems(delivery);
        await delivery.items.markWaiting(expectDefined(other).item, { runAt: minutesFromNow(5) });
        const working = await listed({ jobs, delivery }, itemsNamed('Charlie pool', 'Delta pool'));
        const busy = await claimItems(delivery);
        await delivery.items.markWaiting(named(busy, 'Charlie pool'), { runAt: minutesFromNow(10) });
        // Last, since a job whose items have all ended is due for its close and would be the next one claimed.
        const ended = await listed({ jobs, delivery }, itemsNamed('Ended pool'));
        await delivery.items.markSucceeded(named(await claimItems(delivery), 'Ended pool'), NOW, { changedCount: 1 });
        const plain = await queued(jobs);

        const waits = await jobs.findItemWaits([ended, waiting, working, plain], NOW);

        expect([...waits]).toEqual([[waiting, minutesFromNow(20)]]);
        expect((await jobs.findItemWaits([notAsked], NOW)).get(notAsked)).toEqual(minutesFromNow(5));
        // Once its earliest item is due, the job has work now and is waiting no longer.
        expect([...await jobs.findItemWaits([waiting, notAsked], minutesFromNow(20))]).toEqual([]);
        expect([...await jobs.findItemWaits([], NOW)]).toEqual([]);
      });
    });

    describe('BackgroundJobDelivery.markListed (#4552)', () => {
      it('queues a job whose type has claimed items at its list step, and a job of any other type with no step', async () => {
        const { jobs, step } = world();
        expect(await step(await queued(jobs, withItems()))).toMatchObject({ status: BackgroundJobStatus.QUEUED, step: BackgroundJobStep.LIST, itemCount: null });
        expect(await step(await queued(jobs))).toMatchObject({ step: null, itemCount: null });
      });

      it('[items] [leaves-others] saves each item queued and due at the listing, and moves its job to wait on them with no lease and its tries counted afresh, leaving another job and its items alone', async () => {
        const { jobs, delivery, step, itemsOf } = world();
        const other = await listed({ jobs, delivery }, itemsNamed('Other pool'));
        const claim = await claimed({ jobs, delivery }, withItems());
        const items = itemsNamed('Alpha pool', 'Bravo pool');

        expect(await delivery.markListed(claim, items, minutesFromNow(1))).toBe(true);

        expect(await step(claim.id)).toEqual({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS, itemCount: 2, attempts: 0, leased: false });
        expect(await itemsOf(claim.id)).toEqual(items.map((item) => ({
          name: item.name, subjectId: item.subject.id, status: JobItemStatus.QUEUED, attempts: 0, runAt: minutesFromNow(1), leased: false, completedAt: null, changedCount: null, errorType: null, lastError: null,
        })));
        expect(await step(other)).toMatchObject({ step: BackgroundJobStep.ITEMS, itemCount: 1 });
        expect((await itemsOf(other)).map((item) => item.name)).toEqual(['Other pool']);
      });

      it('[none] moves a job that lists nothing straight to its close, still running on its claim, with an item count of 0', async () => {
        const { jobs, delivery, step, itemsOf } = world();
        const claim = await claimed({ jobs, delivery }, withItems());

        expect(await delivery.markListed(claim, [], NOW)).toBe(true);

        expect(await step(claim.id)).toEqual({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.CLOSE, itemCount: 0, attempts: 1, leased: true });
        expect(await itemsOf(claim.id)).toEqual([]);
        // The try goes on to its close: its claim is the same attempt, at the step the list moved it to.
        expect(await delivery.markSucceeded(claim, NOW, { changedCount: 0 })).toBe(false);
        expect(await delivery.markSucceeded({ ...claim, step: BackgroundJobStep.CLOSE }, NOW, { changedCount: 0 })).toBe(true);
      });

      it('saves nothing on a claim that is no longer the running try, and lists a job once: a second list adds no item', async () => {
        const { jobs, delivery, step, itemsOf } = world();
        const claim = await claimed({ jobs, delivery }, withItems());

        expect(await delivery.markListed({ id: claim.id, attempts: claim.attempts + 1 }, itemsNamed('Stale pool'), NOW)).toBe(false);
        expect(await itemsOf(claim.id)).toEqual([]);
        expect(await step(claim.id)).toMatchObject({ step: BackgroundJobStep.LIST, itemCount: null });

        expect(await delivery.markListed(claim, itemsNamed('Alpha pool'), NOW)).toBe(true);
        expect(await delivery.markListed(claim, itemsNamed('Later pool'), NOW)).toBe(false);
        expect((await itemsOf(claim.id)).map((item) => item.name)).toEqual(['Alpha pool']);
        expect(await step(claim.id)).toMatchObject({ itemCount: 1 });
      });
    });

    describe('BackgroundJobDelivery.claimDue for a job with items (#4552)', () => {
      it('[leaves-others] never claims a job that waits on its items, however long, while one is queued or running, and claims it for its close once the last has ended, leaving a job still waiting alone', async () => {
        const { jobs, delivery, step } = world();
        const waiting = await listed({ jobs, delivery }, itemsNamed('Still running'));
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool', 'Bravo pool'));
        const muchLater = minutesFromNow(24 * 60);
        const claims = (await claimItems(delivery)).filter((claim) => claim.job.id === jobId);

        // Both running, then one ended and one waiting for a retry: still nothing to close.
        expect(await delivery.claimDue({ now: muchLater, limit: 5, leaseUntil: minutesFromNow(24 * 60 + 10) })).toEqual([]);
        expect(await delivery.items.markSucceeded(named(claims, 'Alpha pool'), NOW, { changedCount: 1 })).toBe(true);
        expect(await delivery.items.markRetry(named(claims, 'Bravo pool'), { runAt: minutesFromNow(48 * 60), error: 'No standings', errorType: JobErrorType.BAD_DATA })).toBe(true);
        expect(await delivery.claimDue({ now: muchLater, limit: 5, leaseUntil: minutesFromNow(24 * 60 + 10) })).toEqual([]);

        const [retried] = (await claimItems(delivery, minutesFromNow(48 * 60))).filter((claim) => claim.job.id === jobId);
        expect(await delivery.items.markFailed(expectDefined(retried).item, { error: 'No standings', errorType: JobErrorType.BAD_DATA, completedAt: minutesFromNow(48 * 60) })).toBe(true);
        const closing = await delivery.claimDue({ now: NOW, limit: 5, leaseUntil: minutesFromNow(10) });

        expect(closing.map((job) => [job.id, job.step, job.attempts, job.itemCount])).toEqual([[jobId, BackgroundJobStep.CLOSE, 1, 2]]);
        expect(await step(jobId)).toEqual({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.CLOSE, itemCount: 2, attempts: 1, leased: true });
        expect(await step(waiting)).toMatchObject({ step: BackgroundJobStep.ITEMS, leased: false });
      });

      it('claims a job for its close once: a second claim while the close holds its lease answers nothing, and one after its lease lapsed claims the close again as a new try', async () => {
        const { jobs, delivery } = world();
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool'));
        const [item] = await claimItems(delivery);
        await delivery.items.markSucceeded(expectDefined(item).item, NOW, { changedCount: 1 });

        const first = await delivery.claimDue({ now: NOW, limit: 5, leaseUntil: minutesFromNow(10) });
        const second = await delivery.claimDue({ now: minutesFromNow(5), limit: 5, leaseUntil: minutesFromNow(15) });
        const lapsed = await delivery.claimDue({ now: minutesFromNow(11), limit: 5, leaseUntil: minutesFromNow(21) });

        expect(first.map((job) => job.id)).toEqual([jobId]);
        expect(second).toEqual([]);
        expect(lapsed.map((job) => [job.id, job.step, job.attempts])).toEqual([[jobId, BackgroundJobStep.CLOSE, 2]]);
        // The first close's claim is stale now: it can no longer end the job.
        expect(await delivery.markSucceeded(expectDefined(first[0]), NOW, { changedCount: 1 })).toBe(false);
      });

      it('[step] PrismaBackgroundJobRepository.markClaimed and BackgroundJobDelivery.deleteClaimed refuse every mark of a list try that outlived its lease once the job is at its close, though the close\'s try carries the same attempt number: a late list can never fail, requeue, hold or delete the close', async () => {
        const { jobs, delivery, step } = world();
        // The first list try stalls past its lease; a second try lists, and the item ends.
        const stale = await claimed({ jobs, delivery }, withItems());
        const [second] = await delivery.claimDue({ now: minutesFromNow(11), limit: 1, leaseUntil: minutesFromNow(21) });
        expect(await delivery.markListed(expectDefined(second), itemsNamed('Alpha pool'), minutesFromNow(11))).toBe(true);
        const [item] = await claimItems(delivery, minutesFromNow(11));
        await delivery.items.markSucceeded(expectDefined(item).item, minutesFromNow(11), { changedCount: 1 });
        const [close] = await delivery.claimDue({ now: minutesFromNow(12), limit: 1, leaseUntil: minutesFromNow(22) });
        expect([stale.attempts, expectDefined(close).attempts]).toEqual([1, 1]);

        expect(await delivery.markFailed(stale, { error: 'the stale list threw', errorType: JobErrorType.OTHER, completedAt: minutesFromNow(12) })).toBe(false);
        expect(await delivery.markRetry(stale, { runAt: minutesFromNow(13), error: 'the stale list threw', errorType: JobErrorType.OTHER })).toBe(false);
        expect(await delivery.markWaiting(stale, { runAt: minutesFromNow(13) })).toBe(false);
        expect(await delivery.renewLease(stale, minutesFromNow(60))).toBe(false);
        expect(await delivery.markSucceeded(stale, minutesFromNow(12), { changedCount: 0 })).toBe(false);
        expect(await delivery.deleteClaimed(stale)).toBe(false);

        expect(await step(stale.id)).toEqual({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.CLOSE, itemCount: 1, attempts: 1, leased: true });
        expect(await delivery.markSucceeded(expectDefined(close), minutesFromNow(12), { changedCount: 1 })).toBe(true);
      });

      it('queues a close that threw again at its close step, so its retry closes and never lists a second time', async () => {
        const { jobs, delivery, step, itemsOf } = world();
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool'));
        const [item] = await claimItems(delivery);
        await delivery.items.markSucceeded(expectDefined(item).item, NOW, { changedCount: 1 });
        const [close] = await delivery.claimDue({ now: NOW, limit: 5, leaseUntil: minutesFromNow(10) });

        expect(await delivery.markRetry(expectDefined(close), { runAt: minutesFromNow(1), error: 'connection lost', errorType: JobErrorType.OTHER })).toBe(true);
        expect(await step(jobId)).toMatchObject({ status: BackgroundJobStatus.QUEUED, step: BackgroundJobStep.CLOSE });
        const again = await delivery.claimDue({ now: minutesFromNow(1), limit: 5, leaseUntil: minutesFromNow(11) });

        expect(again.map((job) => [job.id, job.step])).toEqual([[jobId, BackgroundJobStep.CLOSE]]);
        expect(await delivery.markListed(expectDefined(again[0]), itemsNamed('Second listing'), NOW)).toBe(false);
        expect((await itemsOf(jobId)).map((each) => each.name)).toEqual(['Alpha pool']);
      });
    });

    describe('JobItemDelivery.claimDue (#4552)', () => {
      it('[due] [leaves-others] claims due queued items earliest first up to the limit, each with its job, and a running one whose lease ended, never one due later, still leased or ended', async () => {
        const { jobs, delivery, itemsOf } = world();
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool', 'Bravo pool', 'Charlie pool', 'Delta pool'));
        const first = await claimItems(delivery, NOW, 4);
        await delivery.items.markSucceeded(named(first, 'Alpha pool'), NOW, { changedCount: 1 });
        await delivery.items.markRetry(named(first, 'Bravo pool'), { runAt: minutesFromNow(30), error: 'later', errorType: JobErrorType.OTHER });
        await delivery.items.markRetry(named(first, 'Charlie pool'), { runAt: minutesFromNow(2), error: 'soon', errorType: JobErrorType.OTHER });
        // Delta stays running; its lease ends ten minutes on.

        const early = await claimItems(delivery, minutesFromNow(5), 1);
        const late = await claimItems(delivery, minutesFromNow(11));

        expect(first.map((claim) => [claim.item.status, claim.item.attempts, claim.job.id, claim.job.type])).toEqual(Array(4).fill([JobItemStatus.RUNNING, 1, jobId, BackgroundJobType.SETTLE_SLOT_CONTESTS]));
        expect(early.map((claim) => [claim.item.name, claim.item.attempts])).toEqual([['Charlie pool', 2]]);
        expect(late.map((claim) => [claim.item.name, claim.item.attempts])).toEqual([['Delta pool', 2]]);
        expect((await itemsOf(jobId)).map((item) => [item.name, item.status, item.attempts])).toEqual([
          ['Alpha pool', JobItemStatus.SUCCEEDED, 1],
          ['Bravo pool', JobItemStatus.QUEUED, 1],
          ['Charlie pool', JobItemStatus.RUNNING, 2],
          ['Delta pool', JobItemStatus.RUNNING, 2],
        ]);
      });

      it('hands one item to one claim: two claims made one after the other never share an item', async () => {
        const { jobs, delivery } = world();
        await listed({ jobs, delivery }, itemsNamed('Alpha pool', 'Bravo pool', 'Charlie pool'));

        const [one, two] = [await claimItems(delivery, NOW, 2), await claimItems(delivery, NOW, 2)];

        expect([one.length, two.length]).toEqual([2, 1]);
        expect(new Set([...one, ...two].map((claim) => claim.item.id)).size).toBe(3);
      });
    });

    describe('JobItemDelivery: the ends of an item\'s try (#4552)', () => {
      /** A job of two items, both claimed: the one under test, and the other the mark must leave alone. */
      async function twoRunning({ jobs, delivery }: Pick<JobsWorld, 'jobs' | 'delivery'>) {
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool', 'Other pool'));
        const claims = await claimItems(delivery);
        return { jobId, item: named(claims, 'Alpha pool') };
      }
      const untouched = { name: 'Other pool', status: JobItemStatus.RUNNING, attempts: 1, leased: true };

      it('[leaves-others] JobItemDelivery.markSucceeded ends the running try done with what it changed, refuses a stale claim, and leaves the job\'s other item and the job alone', async () => {
        const { jobs, delivery, itemsOf, step } = world();
        const { jobId, item } = await twoRunning({ jobs, delivery });

        expect(await delivery.items.markSucceeded({ ...item, attempts: item.attempts + 1 }, NOW, { changedCount: 9 })).toBe(false);
        expect(await delivery.items.markSucceeded(item, minutesFromNow(1), { changedCount: 3 })).toBe(true);
        expect(await delivery.items.markSucceeded(item, minutesFromNow(2), { changedCount: 9 })).toBe(false);

        const [alpha, other] = await itemsOf(jobId);
        expect(alpha).toMatchObject({ status: JobItemStatus.SUCCEEDED, completedAt: minutesFromNow(1), changedCount: 3, leased: false, lastError: null, errorType: null });
        expect(other).toMatchObject(untouched);
        expect(await step(jobId)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS });
      });

      it('[leaves-others] TryDelivery.markFailed ends the running try failed for good with its error, refuses a stale claim, and leaves the job\'s other item and the job alone', async () => {
        const { jobs, delivery, itemsOf, step } = world();
        const { jobId, item } = await twoRunning({ jobs, delivery });

        expect(await delivery.items.markFailed({ ...item, attempts: item.attempts + 1 }, { error: 'stale', errorType: JobErrorType.BAD_DATA, completedAt: NOW })).toBe(false);
        expect(await delivery.items.markFailed(item, { error: 'The contest never went live', errorType: JobErrorType.BAD_DATA, completedAt: minutesFromNow(1) })).toBe(true);

        const [alpha, other] = await itemsOf(jobId);
        expect(alpha).toMatchObject({ status: JobItemStatus.FAILED, completedAt: minutesFromNow(1), lastError: 'The contest never went live', errorType: JobErrorType.BAD_DATA, leased: false, changedCount: null });
        expect(other).toMatchObject(untouched);
        expect(await step(jobId)).toMatchObject({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS });
        // Failed is final: nothing claims or ends it again.
        expect((await claimItems(delivery, minutesFromNow(60))).map((claim) => claim.item.name)).toEqual(['Other pool']);
      });

      it('[leaves-others] TryDelivery.markRetry puts the running try back in the queue at its run time with its error and its try counted, refusing a stale claim and leaving the other item alone', async () => {
        const { jobs, delivery, itemsOf } = world();
        const { jobId, item } = await twoRunning({ jobs, delivery });

        expect(await delivery.items.markRetry({ ...item, attempts: item.attempts + 1 }, { runAt: minutesFromNow(1), error: 'stale', errorType: JobErrorType.OTHER })).toBe(false);
        expect(await delivery.items.markRetry(item, { runAt: minutesFromNow(1), error: 'connection lost', errorType: JobErrorType.OTHER })).toBe(true);

        const [alpha, other] = await itemsOf(jobId);
        expect(alpha).toMatchObject({ status: JobItemStatus.QUEUED, attempts: 1, runAt: minutesFromNow(1), lastError: 'connection lost', errorType: JobErrorType.OTHER, leased: false, completedAt: null });
        expect(other).toMatchObject(untouched);
      });

      it('[leaves-others] TryDelivery.markDeferred hands the try back with its error and TryDelivery.markWaiting hands it back with none, neither counting as a try, each refusing a stale claim and leaving the other item alone', async () => {
        const { jobs, delivery, itemsOf } = world();
        const { jobId, item } = await twoRunning({ jobs, delivery });

        expect(await delivery.items.markDeferred({ ...item, attempts: item.attempts + 1 }, { runAt: minutesFromNow(1), error: 'stale', errorType: JobErrorType.RATE_LIMITED })).toBe(false);
        expect(await delivery.items.markDeferred(item, { runAt: minutesFromNow(1), error: 'Too many requests', errorType: JobErrorType.RATE_LIMITED })).toBe(true);
        expect((await itemsOf(jobId))[0]).toMatchObject({ status: JobItemStatus.QUEUED, attempts: 0, runAt: minutesFromNow(1), lastError: 'Too many requests', errorType: JobErrorType.RATE_LIMITED, leased: false });

        const [again] = await claimItems(delivery, minutesFromNow(1));
        expect(await delivery.items.markWaiting({ ...expectDefined(again).item, attempts: 5 }, { runAt: minutesFromNow(3) })).toBe(false);
        expect(await delivery.items.markWaiting(expectDefined(again).item, { runAt: minutesFromNow(3) })).toBe(true);

        const [alpha, other] = await itemsOf(jobId);
        expect(alpha).toMatchObject({ status: JobItemStatus.QUEUED, attempts: 0, runAt: minutesFromNow(3), lastError: null, errorType: null, leased: false });
        expect(other).toMatchObject(untouched);
      });

      it('TryDelivery.renewLease holds the claim of the running try for longer, and refuses one whose item was claimed again', async () => {
        const { jobs, delivery } = world();
        const { item } = await twoRunning({ jobs, delivery });

        expect(await delivery.items.renewLease(item, minutesFromNow(30))).toBe(true);
        expect((await claimItems(delivery, minutesFromNow(20))).map((claim) => claim.item.name)).toEqual(['Other pool']);
        const [reclaimed] = await claimItems(delivery, minutesFromNow(31));
        expect(expectDefined(reclaimed).item).toMatchObject({ id: item.id, attempts: 2 });
        expect(await delivery.items.renewLease(item, minutesFromNow(60))).toBe(false);
      });
    });

    describe('JobItemDelivery.endedOf (#4552)', () => {
      it('[counts] [leaves-others] counts the job\'s own items by status, sums what the done ones changed, and names each failed item\'s error kind and the first to fail, counting no other job\'s item', async () => {
        const { jobs, delivery } = world();
        await listed({ jobs, delivery }, itemsNamed('Other one', 'Other two'));
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool', 'Bravo pool', 'Charlie pool', 'Delta pool', 'Echo pool'), minutesFromNow(1));
        const claims = (await claimItems(delivery, minutesFromNow(1))).filter((claim) => claim.job.id === jobId);
        await delivery.items.markSucceeded(named(claims, 'Alpha pool'), minutesFromNow(2), { changedCount: 2 });
        await delivery.items.markSucceeded(named(claims, 'Bravo pool'), minutesFromNow(2), { changedCount: 3 });
        await delivery.items.markFailed(named(claims, 'Charlie pool'), { error: 'Final box scores never arrived', errorType: JobErrorType.BAD_DATA, completedAt: minutesFromNow(4) });
        await delivery.items.markFailed(named(claims, 'Delta pool'), { error: 'The contest never went live', errorType: JobErrorType.TIMEOUT, completedAt: minutesFromNow(3) });
        await delivery.items.markRetry(named(claims, 'Echo pool'), { runAt: minutesFromNow(9), error: 'connection lost', errorType: JobErrorType.OTHER });

        const ended = await delivery.items.endedOf(jobId);

        expect(ended.counts).toEqual({ QUEUED: 1, RUNNING: 0, SUCCEEDED: 2, FAILED: 2 });
        expect(ended.changedCount).toBe(5);
        expect([...ended.failedKinds].sort()).toEqual([JobErrorType.BAD_DATA, JobErrorType.TIMEOUT]);
        expect(ended.firstFailed).toEqual({ name: 'Delta pool', errorType: JobErrorType.TIMEOUT, lastError: 'The contest never went live' });
      });

      it('answers no failed item and nothing changed for a job whose items are all still to run, and all zeros for a job with none', async () => {
        const { jobs, delivery } = world();
        const jobId = await listed({ jobs, delivery }, itemsNamed('Alpha pool'));

        expect(await delivery.items.endedOf(jobId)).toEqual({ counts: { QUEUED: 1, RUNNING: 0, SUCCEEDED: 0, FAILED: 0 }, changedCount: 0, failedKinds: [], firstFailed: null });
        expect(await delivery.items.endedOf(randomUUID())).toEqual({ counts: { QUEUED: 0, RUNNING: 0, SUCCEEDED: 0, FAILED: 0 }, changedCount: 0, failedKinds: [], firstFailed: null });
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

        // A job that ended with failed items goes as a failed one does, never by this rule (#4495).
        expect(await jobs.deleteBatchCompletedBefore(BackgroundJobStatus.SUCCEEDED, minutesFromNow(-50), 2)).toBe(2);
        expect(await state(oldest)).toBeNull();
        expect(await state(older)).toBeNull();
        for (const kept of [newer, afterCutoff, failed, waiting, withItemErrors]) expect(await state(kept)).not.toBeNull();
      });
    });
  },
);
