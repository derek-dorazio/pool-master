/**
 * An in-memory job table (#1439): its record port and its delivery port (#4552), for runner and queue tests that assert what the
 * job table holds rather than which repository calls were made. Its reads and fenced writes pass
 * the same contract cases as the Prisma adapter (contracts/background-jobs.contract.integration).
 */

import { unexercised } from './unexercised';
import type { BackgroundJobClaim, BackgroundJobDelivery, BackgroundJobRepository, JobItemClaim } from '@poolmaster/shared/db';
import { backgroundJobTypeDefinitions } from './background-job-type-definitions';
import { BackgroundJobStatus, BackgroundJobStep, BackgroundJobType, initialBackgroundJobStep, JobItemStatus, canCloseBackgroundJob, REQUEUE_FAILED_JOB, RETRY_FAILED_ITEMS_OF_JOB, JobTrigger, providerSyncJobTypes, type BackgroundJob, type BackgroundJobRequest, type JobErrorType, type JobItem, type JobStart } from '@poolmaster/shared/domain';
import { JobStartMissingError, JobStarts, WEBHOOK_START } from '../../packages/core-api/src/core/job-start';
import type { BackgroundJobHandlers } from '../../packages/core-api/src/modules/background-jobs';

export interface InMemoryBackgroundJobs extends BackgroundJobRepository, BackgroundJobDelivery {
  /** Every job, in the order queued, with the starter's id as queued (the adapter reads the person). */
  rows: (BackgroundJob & { dedupeKey?: string; startedByUserId?: string })[];
  /** The `limit` of every claim, in order. */
  claimLimits: number[];
  /** Every job item (#4552), in the order listed. */
  itemRows: JobItem[];
}

export function inMemoryBackgroundJobs(now: () => Date = () => new Date()): InMemoryBackgroundJobs {
  const rows: InMemoryBackgroundJobs['rows'] = [];
  const claimLimits: number[] = [];
  const itemRows: JobItem[] = [];
  let nextId = 1;
  let nextItemId = 1;

  /** Writes only while the item is still RUNNING on the claim's attempt, as the adapter does. */
  function markItem(claim: JobItemClaim, changes: Partial<JobItem>): boolean {
    const row = itemRows.find((candidate) => candidate.id === claim.id);
    if (!row) throw new Error(`No job item ${claim.id}`);
    if (row.status !== JobItemStatus.RUNNING || row.attempts !== claim.attempts || row.startedAt?.getTime() !== claim.startedAt.getTime()) return false;
    Object.assign(row, changes);
    return true;
  }

  /** Whether an item of the job is still to end: what keeps a job at step ITEMS from its close. */
  const hasOpenItem = (jobId: string) => itemRows.some((item) => item.jobId === jobId && (item.status === JobItemStatus.QUEUED || item.status === JobItemStatus.RUNNING));

  /** Writes only while the job is still RUNNING on the claim's attempt, as the adapter does. */
  function markClaimed(claim: BackgroundJobClaim, changes: Partial<InMemoryBackgroundJobs['rows'][number]>): boolean {
    const row = rows.find((candidate) => candidate.id === claim.id);
    if (!row) throw new Error(`No background job ${claim.id}`);
    if (row.status !== BackgroundJobStatus.RUNNING || row.attempts !== claim.attempts || row.step !== claim.step || row.startedAt?.getTime() !== claim.startedAt?.getTime()) return false;
    Object.assign(row, changes);
    return true;
  }

  function enqueueOne(request: BackgroundJobRequest): boolean {
    return enqueueReturningOne(request).written;
  }

  function enqueueReturningOne(request: BackgroundJobRequest): { written: boolean; job: InMemoryBackgroundJobs['rows'][number] } {
    const waiting = request.dedupeKey === undefined ? undefined : rows.find((row) => row.dedupeKey === request.dedupeKey);
    if (waiting) return { written: false, job: waiting };
    const createdAt = now();
    const job: InMemoryBackgroundJobs['rows'][number] = {
      id: `job-${String(nextId++)}`,
      type: request.type,
      payload: structuredClone(request.payload),
      status: BackgroundJobStatus.QUEUED,
      runAt: request.runAt ?? createdAt,
      attempts: 0,
      itemErrorCount: 0,
      ...(initialBackgroundJobStep(backgroundJobTypeDefinitions.definitionOf(request.type)) !== null && { step: BackgroundJobStep.LIST }),
      dedupeKey: request.dedupeKey,
      ...(request.subject !== undefined && { subject: request.subject }),
      trigger: request.start.trigger,
      startedAs: request.startedAs,
      ...('startedByUserId' in request.start && { startedByUserId: request.start.startedByUserId }),
      ...(request.sportLeagueId !== undefined && { sportLeagueId: request.sportLeagueId }),
      ...(request.sportEventId !== undefined && { sportEventId: request.sportEventId }),
      createdAt,
    };
    rows.push(job);
    return { written: true, job };
  }

  /** A root admin's retry of failed items (#4495): the job waits on them again, as the adapter writes it. */
  function retryItems(jobId: string, failed: JobItem[], at: Date): BackgroundJob | null {
    const row = rows.find((candidate) => candidate.id === jobId);
    if (row === undefined || failed.length === 0 || row.step !== BackgroundJobStep.CLOSE || !(RETRY_FAILED_ITEMS_OF_JOB.from as readonly BackgroundJobStatus[]).includes(row.status)) return null;
    Object.assign(row, { status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.ITEMS, runAt: at, startedAt: at, attempts: 0, leaseUntil: undefined, completedAt: undefined, itemErrorCount: 0 });
    for (const item of failed) Object.assign(item, { status: JobItemStatus.QUEUED, runAt: at, attempts: 0, leaseUntil: undefined, completedAt: undefined });
    return { ...row };
  }
  /** Postgres orders an enum column by the order its values are declared in. */
  const declaredAt = (status: JobItemStatus) => Object.values(JobItemStatus).indexOf(status);
  const failedItemsOf = (jobId: string) => itemRows.filter((item) => item.jobId === jobId && item.status === JobItemStatus.FAILED);

  return {
    rows,
    claimLimits,
    itemRows,
    items: {
      claimDue: ({ now: at, limit, leaseUntil }) => {
        const due = itemRows
          .filter((item) => (item.status === JobItemStatus.QUEUED && item.runAt <= at) || (item.status === JobItemStatus.RUNNING && item.leaseUntil !== undefined && item.leaseUntil <= at))
          .sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, limit);
        for (const item of due) Object.assign(item, { status: JobItemStatus.RUNNING, attempts: item.attempts + 1, startedAt: at, leaseUntil });
        return Promise.resolve(due.flatMap((item) => {
          const job = rows.find((row) => row.id === item.jobId);
          return job === undefined ? [] : [{ item: { ...item, startedAt: at }, job: { ...job } }];
        }));
      },
      markSucceeded: (claim, completedAt, { changedCount }) =>
        Promise.resolve(markItem(claim, { status: JobItemStatus.SUCCEEDED, completedAt, leaseUntil: undefined, lastError: undefined, errorType: undefined, changedCount })),
      renewLease: (claim, leaseUntil) => Promise.resolve(markItem(claim, { leaseUntil })),
      markRetry: (claim, { runAt, error, errorType }) =>
        Promise.resolve(markItem(claim, { status: JobItemStatus.QUEUED, runAt, lastError: error, errorType, leaseUntil: undefined })),
      markDeferred: (claim, { runAt, error, errorType }) =>
        Promise.resolve(markItem(claim, { status: JobItemStatus.QUEUED, runAt, attempts: claim.attempts - 1, lastError: error, errorType, leaseUntil: undefined })),
      markWaiting: (claim, { runAt }) =>
        Promise.resolve(markItem(claim, { status: JobItemStatus.QUEUED, runAt, attempts: claim.attempts - 1, lastError: undefined, errorType: undefined, leaseUntil: undefined })),
      markFailed: (claim, { error, errorType, completedAt }) =>
        Promise.resolve(markItem(claim, { status: JobItemStatus.FAILED, lastError: error, errorType, completedAt, leaseUntil: undefined })),
      endedOf: (jobId) => {
        const own = itemRows.filter((item) => item.jobId === jobId);
        const counts = { [JobItemStatus.QUEUED]: 0, [JobItemStatus.RUNNING]: 0, [JobItemStatus.SUCCEEDED]: 0, [JobItemStatus.FAILED]: 0 };
        for (const item of own) counts[item.status] += 1;
        const failed = own.filter((item) => item.status === JobItemStatus.FAILED)
          .sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0));
        const first = failed.at(0);
        return Promise.resolve({
          counts,
          changedCount: own.reduce((sum, item) => sum + (item.status === JobItemStatus.SUCCEEDED ? item.changedCount ?? 0 : 0), 0),
          failedKinds: failed.flatMap((item): JobErrorType[] => (item.errorType === undefined ? [] : [item.errorType])),
          firstFailed: first?.errorType === undefined ? null : { name: first.name, errorType: first.errorType, lastError: first.lastError ?? '' },
        });
      },
    },
    markListed: (claim, items, at) => {
      const row = rows.find((candidate) => candidate.id === claim.id);
      if (!row) throw new Error(`No background job ${claim.id}`);
      if (row.status !== BackgroundJobStatus.RUNNING || row.attempts !== claim.attempts || row.step !== BackgroundJobStep.LIST || row.startedAt?.getTime() !== claim.startedAt?.getTime()) return Promise.resolve(false);
      if (items.length === 0) {
        Object.assign(row, { step: BackgroundJobStep.CLOSE, itemCount: 0 });
        return Promise.resolve(true);
      }
      Object.assign(row, { step: BackgroundJobStep.ITEMS, itemCount: items.length, leaseUntil: undefined, attempts: 0 });
      for (const { subject, name } of items) {
        const held = itemRows.some((item) => item.jobId === row.id && (subject.code === undefined ? item.subject.id === subject.id : item.subject.code === subject.code));
        if (!held) itemRows.push({ id: `item-${String(nextItemId++)}`, jobId: row.id, subject, name, status: JobItemStatus.QUEUED, runAt: at, attempts: 0, createdAt: at });
      }
      return Promise.resolve(true);
    },
    enqueueAll: (requests) => Promise.resolve(requests.filter((request) => enqueueOne(request)).length),
    enqueueReturning: (request) => Promise.resolve({ ...enqueueReturningOne(request).job }),
    hasDueProviderSync: (at) => Promise.resolve(rows.some((row) => row.status === BackgroundJobStatus.QUEUED && row.runAt <= at && providerSyncJobTypes(backgroundJobTypeDefinitions.allDefinitions()).includes(row.type))),
    hasActiveJob: ({ type, sportEventId, now: at }) => Promise.resolve(rows.some((row) => row.type === type && row.sportEventId === sportEventId
      && (row.status === BackgroundJobStatus.RUNNING || (row.status === BackgroundJobStatus.QUEUED && row.runAt <= at)))),
    queuedRunAtOf: (dedupeKeys) => Promise.resolve(new Map(rows.flatMap((row) => (row.dedupeKey !== undefined && dedupeKeys.includes(row.dedupeKey) ? [[row.dedupeKey, row.runAt] as const] : [])))),
    claimDue: ({ now: at, limit, leaseUntil }) => {
      claimLimits.push(limit);
      // What a job is due for, as the adapter's one rule says it (`DueRowClaims`, `jobDueFor`).
      const dueFor = (row: InMemoryBackgroundJobs['rows'][number]): 'TRY' | 'CLOSE' | null => {
        if (row.status === BackgroundJobStatus.QUEUED) return row.runAt <= at ? 'TRY' : null;
        if (row.status !== BackgroundJobStatus.RUNNING) return null;
        if (row.step !== BackgroundJobStep.ITEMS) return row.leaseUntil !== undefined && row.leaseUntil <= at ? 'TRY' : null;
        return hasOpenItem(row.id) ? null : 'CLOSE';
      };
      const due = rows
        .filter((row) => dueFor(row) !== null)
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime())
        .slice(0, limit);
      for (const row of due) {
        if (dueFor(row) === 'CLOSE') Object.assign(row, { step: BackgroundJobStep.CLOSE, attempts: row.attempts + 1, leaseUntil });
        else Object.assign(row, { status: BackgroundJobStatus.RUNNING, attempts: row.attempts + 1, startedAt: at, leaseUntil: leaseUntil, dedupeKey: undefined });
      }
      return Promise.resolve(due.map((row) => ({ ...row })));
    },
    markSucceeded: (claim, completedAt, { changedCount, heldBack, result }) =>
      Promise.resolve(markClaimed(claim, {
        status: BackgroundJobStatus.SUCCEEDED,
        completedAt,
        leaseUntil: undefined,
        lastError: undefined,
        changedCount,
        errorType: heldBack,
        itemErrorCount: 0,
        ...(result !== undefined && { result }),
      })),
    markCompletedWithItemErrors: (claim, completedAt, { changedCount, heldBack, result, itemErrorCount }) =>
      Promise.resolve(markClaimed(claim, {
        status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS,
        completedAt,
        leaseUntil: undefined,
        lastError: undefined,
        changedCount,
        errorType: heldBack,
        itemErrorCount,
        ...(result !== undefined && { result }),
      })),
    renewLease: (claim, leaseUntil) => Promise.resolve(markClaimed(claim, { leaseUntil })),
    markRetry: (claim, { runAt, error, errorType }) =>
      Promise.resolve(markClaimed(claim, { status: BackgroundJobStatus.QUEUED, runAt, lastError: error, errorType, leaseUntil: undefined })),
    markDeferred: (claim, { runAt, error, errorType }) =>
      Promise.resolve(markClaimed(claim, { status: BackgroundJobStatus.QUEUED, runAt, attempts: claim.attempts - 1, lastError: error, errorType, leaseUntil: undefined })),
    markWaiting: (claim, { runAt }) =>
      Promise.resolve(markClaimed(claim, { status: BackgroundJobStatus.QUEUED, runAt, attempts: claim.attempts - 1, lastError: undefined, errorType: undefined, leaseUntil: undefined })),
    markFailed: (claim, { error, errorType, completedAt, result, itemErrorCount }) =>
      Promise.resolve(markClaimed(claim, { status: BackgroundJobStatus.FAILED, lastError: error, errorType, completedAt, leaseUntil: undefined, itemErrorCount: itemErrorCount ?? 0, ...(result !== undefined && { result }) })),
    findLatestRemap: unexercised('BackgroundJobRepository.findLatestRemap'),
    requeueFailed: (jobId, now) => {
      const row = rows.find((candidate) => candidate.id === jobId);
      if (!row) return Promise.resolve({ outcome: 'NOT_FOUND' as const });
      if (!(REQUEUE_FAILED_JOB.from as readonly BackgroundJobStatus[]).includes(row.status)) return Promise.resolve({ outcome: 'NOT_FAILED' as const });
      Object.assign(row, { status: BackgroundJobStatus.QUEUED, runAt: now, attempts: 0, leaseUntil: undefined, completedAt: undefined });
      return Promise.resolve({ outcome: 'REQUEUED' as const, job: { ...row } });
    },
    requeueFailedItems: (jobId, at) => {
      const failed = failedItemsOf(jobId);
      const job = retryItems(jobId, failed, at);
      return Promise.resolve(job === null ? { outcome: 'NO_FAILED_ITEMS' as const } : { outcome: 'REQUEUED' as const, job, itemsToRun: failed.length });
    },
    requeueFailedItem: ({ jobId, itemId }, at) => {
      const job = retryItems(jobId, failedItemsOf(jobId).filter((item) => item.id === itemId), at);
      if (job !== null) return Promise.resolve({ outcome: 'REQUEUED' as const, job, itemsToRun: 1 });
      return Promise.resolve({ outcome: itemRows.some((item) => item.id === itemId && item.jobId === jobId) ? 'NOT_FAILED' as const : 'NOT_FOUND' as const });
    },
    findJob: (jobId) => {
      const row = rows.find((candidate) => candidate.id === jobId);
      return Promise.resolve(row === undefined ? null : { ...row });
    },
    countItemsByStatus: (jobId) => {
      const counts = { [JobItemStatus.QUEUED]: 0, [JobItemStatus.RUNNING]: 0, [JobItemStatus.SUCCEEDED]: 0, [JobItemStatus.FAILED]: 0 };
      for (const item of itemRows) if (item.jobId === jobId) counts[item.status] += 1;
      return Promise.resolve(counts);
    },
    findItems: (jobId, statuses) => Promise.resolve(itemRows
      .filter((item) => item.jobId === jobId && statuses.includes(item.status))
      .sort((a, b) => declaredAt(b.status) - declaredAt(a.status) || a.name.localeCompare(b.name))
      .map((item) => ({ ...item }))),
    closeFailed: (jobId, { now: at }) => {
      const row = rows.find((candidate) => candidate.id === jobId);
      if (!row) return Promise.resolve({ outcome: 'NOT_FOUND' as const });
      if (!canCloseBackgroundJob(row.status)) return Promise.resolve({ outcome: 'NOT_FAILED' as const });
      Object.assign(row, { status: BackgroundJobStatus.CLOSED, closedAt: at });
      return Promise.resolve({ outcome: 'CLOSED' as const, job: { ...row } });
    },
    findOpenFailedOfTypes: () => Promise.reject(new Error('Open failed jobs are read against Postgres in failed-job-findings.integration')),
    findSubjectsWithOpenFailure: () => Promise.reject(new Error('Open failed jobs are read against Postgres in failed-job-findings.integration')),
    countOpenFailedOfTypesByScope: () => Promise.reject(new Error('Open failed jobs are counted against Postgres in failed-job-findings.integration')),
    deleteBatchFailedOfTypesBefore: () => Promise.reject(new Error('Failed job retention is tested against Postgres in failed-job-findings.integration')),
    deletePageDoneFailedBefore: () => Promise.reject(new Error('Failed job retention is tested against Postgres in failed-job-findings.integration')),
    deleteClaimed: (claim) => {
      const row = rows.find((candidate) => candidate.id === claim.id);
      if (!row) throw new Error(`No background job ${claim.id}`);
      if (row.status !== BackgroundJobStatus.RUNNING || row.attempts !== claim.attempts || row.step !== claim.step || row.startedAt?.getTime() !== claim.startedAt?.getTime()) return Promise.resolve(false);
      rows.splice(rows.indexOf(row), 1);
      return Promise.resolve(true);
    },
    deleteBatchCompletedBefore: (status, cutoff, limit) => {
      const batch = rows
        .filter((row) => row.status === status && row.completedAt !== undefined && row.completedAt < cutoff)
        // Earliest completed first, as the adapter's batch read orders them.
        .sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0))
        .slice(0, limit);
      for (const row of batch) rows.splice(rows.indexOf(row), 1);
      return Promise.resolve(batch.length);
    },
    findItemWaits: (jobIds, at) => {
      const waits = new Map<string, Date>();
      for (const jobId of jobIds) {
        const open = itemRows.filter((item) => item.jobId === jobId && (item.status === JobItemStatus.QUEUED || item.status === JobItemStatus.RUNNING));
        if (open.length === 0 || open.some((item) => item.status === JobItemStatus.RUNNING || item.runAt <= at)) continue;
        waits.set(jobId, new Date(Math.min(...open.map((item) => item.runAt.getTime()))));
      }
      return Promise.resolve(waits);
    },
    findActivity: () => Promise.reject(new Error('Activity reads are tested against Postgres in background-jobs.integration')),
    findAttentionActivity: () => Promise.reject(new Error('Activity reads are tested against Postgres in background-jobs.integration')),
    countByScope: () => Promise.reject(new Error('Job counts by scope are tested against Postgres in background-jobs.integration')),
    findLatestRunAt: ({ type, by, ids, dueBy }) => {
      const latest = new Map<string, Date>();
      for (const row of rows) {
        const id = row[by];
        if (row.type !== type || id === undefined || !ids.includes(id) || row.runAt > dueBy) continue;
        const seen = latest.get(id);
        if (seen === undefined || row.runAt > seen) latest.set(id, row.runAt);
      }
      return Promise.resolve(latest);
    },
  };
}

/**
 * A handler for every job type: the ones given, and for the rest one that throws, so a test whose
 * code queues a job it did not expect sees that job fail rather than pass unnoticed.
 */
export function jobHandlers(handlers: Partial<BackgroundJobHandlers>): BackgroundJobHandlers {
  const unexpected = (type: BackgroundJobType) => () => Promise.reject(new Error(`No ${type} job was expected in this test`));
  // A type with claimed items has a list and an item (#4552): its unexpected job fails at its list.
  const unexpectedOf = (type: BackgroundJobType) => (backgroundJobTypeDefinitions.definitionOf(type).itemsRun === null
    ? unexpected(type)
    : { list: unexpected(type), item: unexpected(type) });
  return Object.fromEntries(Object.values(BackgroundJobType)
    .map((type) => [type, handlers[type] ?? unexpectedOf(type)])) as BackgroundJobHandlers;
}

/** What a test's directly written job says started it, where the test is not about that. */
export const TEST_JOB_START: JobStart = { trigger: JobTrigger.SCHEDULE };

/**
 * The tests' one job start scope (#3152), as the app has one: the test app's request plugin, the
 * sweeps a test runs (`runnableSweep`) and the job runners a test builds open it, and the test
 * queues read it through `testCurrentJobStart`.
 */
export const testJobStarts = new JobStarts();

/**
 * A test queue's `currentStart` (#1861, #3414): what the entry point under way says, as in the app:
 * a request through the test app, a sweep, a job runner's handler, or `withTestJobStart` around a
 * service a test calls directly, standing for the entry point that calls it in the app. With none
 * under way it throws `JobStartMissingError`, as the app does.
 */
export const testCurrentJobStart = (): JobStart => testJobStarts.current();

/**
 * Runs `work` as if an entry point that records `start` were under way (#3152), for a test that
 * calls a service directly and checks what its job records. The app has no such call: its starts
 * come only from the request plugin, the sweeps and the runner.
 */
export function withTestJobStart<T>(start: JobStart, work: () => T): T {
  return testJobStarts.runRequest(() => start, work);
}

/**
 * A job row the test lays itself, stamped {@link TEST_JOB_START} unless an entry point's scope is
 * already open around it, as no app entry point queued it.
 */
export function asTestLaidJob<T>(work: () => T): T {
  return hasJobStart() ? work() : withTestJobStart(TEST_JOB_START, work);
}

/** Whether an entry point's job start scope is open around the work in progress. */
function hasJobStart(): boolean {
  try {
    testJobStarts.current();
    return true;
  } catch (error) {
    if (error instanceof JobStartMissingError) return false;
    throw error;
  }
}

/**
 * An entry point a test stands in for when it calls a service directly (#3414): it runs `work`
 * under the job start scope that entry point opens in the app, so the jobs the service queues
 * record what they would there.
 */
export type TestEntryPoint = <T>(work: () => T) => T;

/**
 * An entry point that can open only around async work, as one that first awaits something of its
 * own (a user row) must. `calledVia` takes one only for methods that answer a Promise.
 */
export type AsyncTestEntryPoint = <T>(work: () => Promise<T>) => Promise<T>;

type AsyncMethod = (...args: never[]) => Promise<unknown>;
type Method = (...args: never[]) => unknown;

/** The signed-in person a test's ADMIN or COMMISSIONER request stands for, where the test is not about who. */
export const TEST_REQUEST_USER_ID = 'job-start-test-user';


/** What a root admin's request's jobs record, for the person `viaAdmin` signs in. */
export const adminStart = (startedByUserId: string = TEST_REQUEST_USER_ID): JobStart => ({ trigger: JobTrigger.ADMIN, startedByUserId });

/** What a commissioner's request's jobs record, for the person `viaCommissioner` signs in. */
export const commissionerStart = (startedByUserId: string = TEST_REQUEST_USER_ID): JobStart => ({ trigger: JobTrigger.COMMISSIONER, startedByUserId });

/**
 * What a sweep's jobs record, read from the app's own scope rather than copied (its constant stays
 * private to `core/job-start.ts`).
 */
export const SWEEP_START: JobStart = testJobStarts.runSweep(() => testJobStarts.current());

/** What the jobs a job's handler queues record, and those a member's request asks for, read the same way. */
export const SYSTEM_START: JobStart = testJobStarts.runJobHandler(() => testJobStarts.current());

export { WEBHOOK_START };

/** A timed sweep or the sync scheduler (`LockedSweep`): its jobs record SCHEDULE. */
export const viaSweep: TestEntryPoint = (work) => testJobStarts.runSweep(work);

/** A background job's handler (`BackgroundJobRunner`): the jobs it queues record SYSTEM. */
export const viaJobHandler: TestEntryPoint = (work) => testJobStarts.runJobHandler(work);

/** The provider webhook receiver: its jobs record WEBHOOK. */
export const viaWebhook: TestEntryPoint = (work) => withTestJobStart(WEBHOOK_START, work);

/** A member's request that asks for upkeep (the request plugin's SYSTEM start). */
export const viaMemberRequest: TestEntryPoint = (work) => withTestJobStart(SYSTEM_START, work);

/** A root admin's request: its jobs record ADMIN with the signed-in person. */
export function viaAdmin(startedByUserId: string = TEST_REQUEST_USER_ID): TestEntryPoint {
  return (work) => withTestJobStart(adminStart(startedByUserId), work);
}

/** A commissioner's request: its jobs record COMMISSIONER with the signed-in person. */
export function viaCommissioner(startedByUserId: string = TEST_REQUEST_USER_ID): TestEntryPoint {
  return (work) => withTestJobStart(commissionerStart(startedByUserId), work);
}

/** Which entry point calls each of a service's methods in the app; a method left out opens none. */
export type TestEntryPoints<T> = { [K in keyof T]?: T[K] extends AsyncMethod ? TestEntryPoint | AsyncTestEntryPoint : TestEntryPoint };

/** The methods of `T` that answer no Promise; an async-only entry point for the whole service needs none. */
type SyncMethodsOf<T> = { [K in keyof T]: T[K] extends Method ? (T[K] extends AsyncMethod ? never : K) : never }[keyof T];

/** One entry point for every method of `T`: an async-only one only when every method is async. */
type WholeServiceEntry<T> = [SyncMethodsOf<T>] extends [never] ? TestEntryPoint | AsyncTestEntryPoint : TestEntryPoint;

/**
 * `service` as its entry points call it (#3414): each method runs under the job start scope of
 * the entry point that calls it in the app, given once for the whole service or per method, with
 * `overrides` for the methods another entry point calls. Inside an entry point the test opened
 * itself, the service runs under that one. A method with no entry point runs with none, so a job
 * it queues throws, as in the app.
 */
export function calledVia<T extends object>(service: T, entry: WholeServiceEntry<T> | TestEntryPoints<T>, overrides: TestEntryPoints<T> = {}): T {
  // The parameter types admit an async-only entry point only for a method that answers a Promise,
  // so each call below hands it async work.
  const entryOf = (key: PropertyKey): TestEntryPoint | undefined =>
    (overrides as Record<PropertyKey, TestEntryPoint | undefined>)[key]
      ?? (typeof entry === 'function' ? entry as TestEntryPoint : (entry as Record<PropertyKey, TestEntryPoint | undefined>)[key]);
  // A method a test sets on the service afterwards (as `jest.spyOn` does, around the method it
  // read here) is answered as set: it already calls through the entry point.
  const setAfter = new Set<PropertyKey>();
  return new Proxy(service, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      const run = entryOf(key);
      if (typeof value !== 'function' || run === undefined || setAfter.has(key)) return value;
      const call = (args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(target, args);
      // Called inside an entry point the test already opened, the service runs under it, as a
      // service another one calls runs under its caller's entry point in the app.
      return (...args: unknown[]) => (hasJobStart() ? call(args) : run(() => call(args)));
    },
    set(target, key, value, receiver) {
      setAfter.add(key);
      return Reflect.set(target, key, value, receiver);
    },
  });
}
