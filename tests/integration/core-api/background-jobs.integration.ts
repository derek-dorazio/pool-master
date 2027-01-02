/**
 * #1440 — the background job table against Postgres: the claim is a row-locking query, the dedupe
 * key a unique index and a job's commit is its caller's transaction's, so each is proved here
 * against the real table rather than a fake.
 */
import { syncRunOutcome } from '../../support/sync-run-payload';
import { SCHEDULED_SCORES_RUN, seedSyncRun } from '../../support/sync-run-fixtures';
import { randomUUID } from 'node:crypto';
import { asAppClient } from '../../support/prisma-double';
import { outsideUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { JobStartedAs, BackgroundJobStatus, BackgroundJobType, JobErrorType, JobTrigger, ProviderCode, ReleaseAttemptOutcome, ReleaseCheckHold, ReleaseCheckKey, Sport, type ReleaseAttemptResult, type ReleaseCheck } from '@poolmaster/shared/domain';
import { releaseSportEventJob, releaseSportEventJobHandler } from '../../../packages/core-api/src/modules/events/release-sport-event-job';
import { integrationJobUnitOfWork, asWriteRouteCalls, jobDeliveryCalls,
  asWriteRoute,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationOwners,
} from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import {
} from '../../../packages/core-api/src/adapters/prisma-background-job-repository';
import { jobHandlers, TEST_JOB_START, testCurrentJobStart, testJobStarts, asTestLaidJob, viaSweep } from '../../support/in-memory-background-jobs';
import { expectDefined } from '../../support/expect-defined';
import {
  BackgroundJobQueue,
  BackgroundJobRetention,
  BackgroundJobRunner,
  QueuesJobs,
} from '../../../packages/core-api/src/modules/background-jobs';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { recordStatements } from '../statement-log';
import { createSlottedEvent } from '../../support/slotted-events';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { enqueueOne, enqueueOneReturning } from '../../support/enqueue-one';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());
beforeEach(async () => {
  await getPrisma().backgroundJob.deleteMany();
});

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

/** Each job's event, by the label a test gave it: a job names its event by id. */
const labelOfEvent = new Map<string, string>();

function syncPayload(label: string) {
  const sportEventId = randomUUID();
  labelOfEvent.set(sportEventId, label);
  return { of: EventSyncOf.OWN_RUN, sportEventId };
}

/** A claim time just after the jobs were queued: their run time is the database's clock, not this one's. */
function soonAfterQueued(): Date {
  return new Date(Date.now() + 1000);
}

/** The delivery port (#4552), each call in a unit of its own, as the runner gives it. */
function delivery() {
  return jobDeliveryCalls();
}

function repository() {
  // A repository test: every call runs in a unit of its own, as the queue's and the runner's callers give it.
  return asWriteRouteCalls(integrationOwners().jobQueue.backgroundJobs);
}

describe('background job table (#1440)', () => {
  it('runs each of many jobs exactly once when two runners drain the table at the same time', async () => {
    const jobs = repository();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const eventIds = Array.from({ length: 8 }, (_, index) => `two-runners-${String(index)}`);
    for (const eventId of eventIds) {
      await asWriteRoute(() => enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, syncPayload(eventId)));
    }
    const ran: string[] = [];
    const runner = () => new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: integrationJobUnitOfWork(getAppPrisma()),
      jobs: delivery(),
      handlers: jobHandlers({
        SYNC_EVENT_FIELD: async (payload) => {
          ran.push(labelOfEvent.get(payload.sportEventId) ?? payload.sportEventId);
          await new Promise((resolve) => { setTimeout(resolve, 5); });
          return { changedCount: 1 };
        },
      }),
    });

    await Promise.all([runner().drain(), runner().drain()]);

    expect([...ran].sort()).toEqual([...eventIds].sort());
    const rows = await getPrisma().backgroundJob.findMany();
    expect(rows.every((row) => row.status === BackgroundJobStatus.SUCCEEDED && row.attempts === 1 && row.completedAt !== null)).toBe(true);
  });

  it('finds nothing due on an idle poll in one read with no transaction, and claims a due job once there is one (#1446)', async () => {
    const jobs = repository();
    const now = soonAfterQueued();

    // The repository's own statements: an idle claim writes nothing, so it is read with no unit around it.
    const bare = integrationOwners().jobQueue.jobDelivery;
    const idle = await recordStatements(() => bare.claimDue({ now, limit: 2, leaseUntil: new Date(now.getTime() + 5 * MINUTE) }));

    expect(idle.result).toEqual([]);
    expect(idle.statements.map((statement) => statement.sql.trim().split(/\s+/)[0])).toEqual(['SELECT']);

    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('idle-then-due'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const due = await delivery().claimDue({ now: soonAfterQueued(), limit: 2, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    expect(due).toEqual([expect.objectContaining({ status: BackgroundJobStatus.RUNNING, attempts: 1 })]);
  });

  it('claims a running job again only once its lease has ended, counting one more attempt', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('lease'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [claimed] = await delivery().claimDue({ now, limit: 5, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    expect(claimed).toMatchObject({ status: BackgroundJobStatus.RUNNING, attempts: 1 });

    await expect(delivery().claimDue({ now: new Date(now.getTime() + 5 * MINUTE - 1), limit: 5, leaseUntil: new Date(now.getTime() + 10 * MINUTE) }))
      .resolves.toEqual([]);
    const [reclaimed] = await delivery().claimDue({ now: new Date(now.getTime() + 5 * MINUTE), limit: 5, leaseUntil: new Date(now.getTime() + 10 * MINUTE) });

    expect(reclaimed).toMatchObject({ id: claimed.id, status: BackgroundJobStatus.RUNNING, attempts: 2 });
    expect(reclaimed.leaseUntil).toEqual(new Date(now.getTime() + 10 * MINUTE));
  });

  it('writes no mark from a stale claim once the job was claimed again on a later attempt', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('stale'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [stale] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    const [current] = await delivery().claimDue({ now: new Date(now.getTime() + 5 * MINUTE), limit: 1, leaseUntil: new Date(now.getTime() + 10 * MINUTE) });

    await expect(delivery().markSucceeded(current, now, { changedCount: 0 })).resolves.toBe(true);
    await expect(delivery().markRetry(stale, { runAt: now, error: 'late failure', errorType: JobErrorType.OTHER })).resolves.toBe(false);
    await expect(delivery().markFailed(stale, { error: 'late failure', errorType: JobErrorType.OTHER, completedAt: now })).resolves.toBe(false);

    const row = await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: current.id } });
    expect(row).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, attempts: 2, lastError: null });
  });

  it('queues a deferred try again for its time with the attempt handed back, and a stale claim cannot defer it', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('deferred'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [claimed] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    const deferUntil = new Date(now.getTime() + 2 * MINUTE);

    await expect(delivery().markDeferred(claimed, { runAt: deferUntil, error: 'provider is rate limiting', errorType: JobErrorType.RATE_LIMITED })).resolves.toBe(true);
    await expect(delivery().markDeferred(claimed, { runAt: deferUntil, error: 'again', errorType: JobErrorType.RATE_LIMITED })).resolves.toBe(false);

    const row = await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: claimed.id } });
    expect(row).toMatchObject({
      status: BackgroundJobStatus.QUEUED,
      attempts: 0,
      runAt: deferUntil,
      leaseUntil: null,
      lastError: 'provider is rate limiting',
      errorType: JobErrorType.RATE_LIMITED,
    });
  });

  it('queues a waiting try again for its time with the attempt handed back and an earlier error cleared, and a stale claim cannot make it wait', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('waiting'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [first] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    await delivery().markRetry(first, { runAt: now, error: 'provider timed out', errorType: JobErrorType.TIMEOUT });
    const [claimed] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    const runAgainAt = new Date(now.getTime() + 10 * MINUTE);

    await expect(delivery().markWaiting(claimed, { runAt: runAgainAt })).resolves.toBe(true);
    await expect(delivery().markWaiting(claimed, { runAt: runAgainAt })).resolves.toBe(false);

    const row = await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: claimed.id } });
    expect(row).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, runAt: runAgainAt, leaseUntil: null, lastError: null, errorType: null });
  });

  it('lets a new job with the same dedupe key queue while the first waits to be retried', async () => {
    const jobs = repository();
    const request = { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('retry-key'), dedupeKey: 'SYNC_EVENT_FIELD:retry-key', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP };
    await asWriteRoute(() => jobs.enqueueAll([request]));
    const now = soonAfterQueued();
    const [claimed] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    await delivery().markRetry(claimed, { runAt: new Date(now.getTime() + MINUTE), error: 'provider timed out', errorType: JobErrorType.TIMEOUT });

    await expect(jobs.enqueueAll([request])).resolves.toBe(1);
    await expect(getPrisma().backgroundJob.count({ where: { status: BackgroundJobStatus.QUEUED } })).resolves.toBe(2);
  });

  it('leaves no job behind when the transaction that queued it rolls back', async () => {
    await expect(asWriteRoute(async () => {
      await repository().enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('rolled-back'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
      throw new Error('the change that caused the job failed');
    })).rejects.toThrow('the change that caused the job failed');

    await expect(getPrisma().backgroundJob.count()).resolves.toBe(0);
  });

  it('coalesces queued jobs sharing a dedupe key, and queues a fresh one once the first is claimed', async () => {
    const jobs = repository();
    const request = { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('dedupe'), dedupeKey: 'SYNC_EVENT_FIELD:dedupe', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP };

    await asWriteRoute(() => expect(jobs.enqueueAll([request])).resolves.toBe(1));
    await expect(jobs.enqueueAll([request])).resolves.toBe(0);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(1);

    const now = soonAfterQueued();
    await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    await expect(jobs.enqueueAll([request])).resolves.toBe(1);

    const rows = await getPrisma().backgroundJob.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((row) => [row.status, row.dedupeKey])).toEqual([
      [BackgroundJobStatus.RUNNING, null],
      [BackgroundJobStatus.QUEUED, 'SYNC_EVENT_FIELD:dedupe'],
    ]);
  });

  it('records a retry as QUEUED at its new run time and a failure as FAILED, each keeping its error type and the error cut to its limit, with no changed count', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('retry'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    await jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('fail'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]);
    const now = soonAfterQueued();
    const [retried, failed] = await delivery().claimDue({ now, limit: 2, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    const longError = 'x'.repeat(TEST_TUNING.jobs.errorMaxChars + 50);

    await delivery().markRetry(retried, { runAt: new Date(now.getTime() + MINUTE), error: 'provider timed out', errorType: JobErrorType.TIMEOUT });
    await delivery().markFailed(failed, { error: longError, errorType: JobErrorType.PROVIDER_ERROR, completedAt: now });

    const retriedRow = await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: retried.id } });
    const failedRow = await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: failed.id } });
    expect(retriedRow).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: new Date(now.getTime() + MINUTE), leaseUntil: null, lastError: 'provider timed out', errorType: JobErrorType.TIMEOUT, changedCount: null });
    expect(failedRow).toMatchObject({ status: BackgroundJobStatus.FAILED, completedAt: now, leaseUntil: null, errorType: JobErrorType.PROVIDER_ERROR, changedCount: null });
    expect(failedRow.lastError).toHaveLength(TEST_TUNING.jobs.errorMaxChars);
  });

  it('counts the jobs whose latest try hit an error type since a time, failed or waiting to retry, grouped by scope, leaving out older, succeeded and other-error jobs (#1881)', async () => {
    const now = new Date();
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * MINUTE);
    const later = new Date(now.getTime() + DAY_MS);
    const leagueId = randomUUID();
    const eventId = randomUUID();
    const rows = [
      { scope: { sportLeagueId: leagueId }, status: BackgroundJobStatus.FAILED, errorType: JobErrorType.RATE_LIMITED, completedAt: hoursAgo(2) },
      { scope: { sportLeagueId: leagueId }, status: BackgroundJobStatus.QUEUED, errorType: JobErrorType.RATE_LIMITED, startedAt: hoursAgo(1) },
      { scope: { sportEventId: eventId }, status: BackgroundJobStatus.FAILED, errorType: JobErrorType.RATE_LIMITED, completedAt: hoursAgo(3) },
      { scope: {}, status: BackgroundJobStatus.FAILED, errorType: JobErrorType.RATE_LIMITED, completedAt: hoursAgo(4) },
      // Left out: failed before the window, retried before it, a different error, and finished fine.
      { scope: { sportLeagueId: leagueId }, status: BackgroundJobStatus.FAILED, errorType: JobErrorType.RATE_LIMITED, completedAt: hoursAgo(25) },
      { scope: { sportEventId: eventId }, status: BackgroundJobStatus.QUEUED, errorType: JobErrorType.RATE_LIMITED, startedAt: hoursAgo(26) },
      { scope: { sportEventId: eventId }, status: BackgroundJobStatus.FAILED, errorType: JobErrorType.TIMEOUT, completedAt: hoursAgo(1) },
      { scope: { sportLeagueId: leagueId }, status: BackgroundJobStatus.SUCCEEDED, errorType: null, startedAt: hoursAgo(1), completedAt: hoursAgo(1) },
    ];
    for (const [index, { scope, ...row }] of rows.entries()) {
      await getPrisma().backgroundJob.create({
        data: { type: BackgroundJobType.SYNC_EVENT_FIELD, trigger: JobTrigger.SYSTEM, startedAs: 'FOLLOW_UP', payload: syncPayload(String(index)), runAt: later, ...scope, ...row },
      });
    }

    const counts = await repository().countByScope({ errorType: JobErrorType.RATE_LIMITED, since: hoursAgo(24) });

    const byScope = (count: { sportLeagueId: string | null; sportEventId: string | null }) => `${count.sportLeagueId ?? '-'}/${count.sportEventId ?? '-'}`;
    expect([...counts].sort((a, b) => byScope(a).localeCompare(byScope(b)))).toEqual([
      { sportLeagueId: null, sportEventId: null, count: 1 },
      { sportLeagueId: null, sportEventId: eventId, count: 1 },
      { sportLeagueId: leagueId, sportEventId: null, count: 2 },
    ].sort((a, b) => byScope(a).localeCompare(byScope(b))));
  });

  it('nightly retention deletes every job finished over 30 days ago, succeeded, closed or failed of a type its next run replaces, keeping newer and unfinished ones and an open failure that needs a root admin however old (#1819, #3309)', async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const rows = {
      succeededLongAgo: { status: BackgroundJobStatus.SUCCEEDED, completedAt: ago(31) },
      succeededRecently: { status: BackgroundJobStatus.SUCCEEDED, completedAt: ago(8) },
      failedLongAgo: { status: BackgroundJobStatus.FAILED, completedAt: ago(31) },
      failedLastWeek: { status: BackgroundJobStatus.FAILED, completedAt: ago(8) },
      queuedOld: { status: BackgroundJobStatus.QUEUED, completedAt: null },
      needsAdminFailedLongAgo: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, status: BackgroundJobStatus.FAILED, completedAt: ago(90) },
      closedLongAgo: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, status: BackgroundJobStatus.CLOSED, completedAt: ago(40), closedAt: ago(31) },
    };
    for (const [eventId, row] of Object.entries(rows)) {
      await getPrisma().backgroundJob.create({
        data: { type: BackgroundJobType.SYNC_EVENT_FIELD, trigger: JobTrigger.SYSTEM, startedAs: 'FOLLOW_UP', payload: syncPayload(eventId), createdAt: ago(60), runAt: ago(60), ...row },
      });
    }

    await asWriteRoute(() => expect(new BackgroundJobRetention(repository(), backgroundJobTypeDefinitions, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch).purge(now)).resolves.toBe(3));

    const kept = await getPrisma().backgroundJob.findMany({ select: { payload: true } });
    expect(kept.map((row) => labelOfEvent.get((row.payload as { sportEventId: string }).sportEventId) ?? '').sort((a, b) => a.localeCompare(b)))
      .toEqual(['failedLastWeek', 'needsAdminFailedLongAgo', 'queuedOld', 'succeededRecently']);
  });

  it('keeps one Activity row for each change in an event\'s release hold: three sweeps holding it for the same checks leave one row, a changed hold a second, the release a third (#1865)', async () => {
    const tiersMissing: ReleaseCheck = { key: ReleaseCheckKey.TIERS_ASSIGNED, passed: false, holds: ReleaseCheckHold.EVERY_RELEASE, value: 3 };
    const setupsOff: ReleaseCheck = { key: ReleaseCheckKey.CONTEST_SETUPS_ON, passed: false, holds: ReleaseCheckHold.AUTOMATIC_RELEASE, value: 0 };
    const held = (sameHoldAsBefore: boolean, failing: ReleaseCheck): ReleaseAttemptResult => ({ outcome: ReleaseAttemptOutcome.HELD, checks: [failing], sameHoldAsBefore });
    const attempts: ReleaseAttemptResult[] = [
      held(false, tiersMissing),
      held(true, tiersMissing),
      held(true, tiersMissing),
      held(false, setupsOff),
      { outcome: ReleaseAttemptOutcome.RELEASED, checks: [] },
    ];
    const heldEventId = randomUUID();
    const jobs = repository();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: integrationJobUnitOfWork(getAppPrisma()),
      jobs: delivery(),
      handlers: jobHandlers({ RELEASE_SPORT_EVENT: releaseSportEventJobHandler({ autoReleaseEvent: async () => expectDefined(attempts.shift()) }) }),
    });

    for (let sweep = 0; sweep < 5; sweep += 1) {
      await asWriteRoute(() => queue.enqueueAll([viaSweep(() => releaseSportEventJob(queue, heldEventId))]));
      await runner.drain();
    }

    const rows = await getPrisma().backgroundJob.findMany({ orderBy: { createdAt: 'asc' }, select: { status: true, result: true } });
    expect(rows.map((row) => [row.status, (row.result as { outcome: string }).outcome])).toEqual([
      [BackgroundJobStatus.SUCCEEDED, ReleaseAttemptOutcome.HELD],
      [BackgroundJobStatus.SUCCEEDED, ReleaseAttemptOutcome.HELD],
      [BackgroundJobStatus.SUCCEEDED, ReleaseAttemptOutcome.RELEASED],
    ]);
  });

  it('deletes a discarded job only under its current claim, leaving it in place for a claim lost to a later attempt', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('lost-discard'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [stale] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + 5 * MINUTE) });
    const [current] = await delivery().claimDue({ now: new Date(now.getTime() + 5 * MINUTE), limit: 1, leaseUntil: new Date(now.getTime() + 10 * MINUTE) });

    await expect(delivery().deleteClaimed(expectDefined(stale))).resolves.toBe(false);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(1);
    await expect(delivery().deleteClaimed(expectDefined(current))).resolves.toBe(true);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(0);
  });
});

describe('the jobs a job\'s answer queues (#3152)', () => {
  const NEXT_RUN = new Date(Date.now() + 60 * MINUTE);
  const queuedFollowers = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_CONTEST }, select: { status: true, dedupeKey: true, trigger: true } });

  /** A RECHECK_REMINDERS job (its handler and outcome share one unit of work) whose handler answers one RESETTLE_CONTEST job. */
  function jobAnsweringOne(end: 'SUCCEEDS' | 'LOSES_ITS_CLAIM') {
    const { queue, runWith } = integrationBackgroundJobs();
    const runner = runWith({
      RECHECK_REMINDERS: async (_payload, context) => {
        if (end === 'LOSES_ITS_CLAIM') {
          // Another task claims the job after its lease lapsed and finishes it first.
          await getPrisma().backgroundJob.update({ where: { id: context.jobId }, data: { attempts: { increment: 1 } } });
        }
        return new QueuesJobs(
          [queue.request(BackgroundJobType.RESETTLE_CONTEST, { contestId: randomUUID(), seasonSlotId: randomUUID(), requestedAt: NEXT_RUN.toISOString() }, { runAt: NEXT_RUN, dedupeKey: `answered:${randomUUID()}` })],
          (queued) => ({ changedCount: queued }),
        );
      },
    });
    return { queue, runner };
  }

  it('writes the answered job with the outcome, started by the job, in the job\'s own unit of work', async () => {
    const { queue, runner } = jobAnsweringOne('SUCCEEDS');
    const job = await asWriteRoute(() => enqueueOneReturning(queue, BackgroundJobType.RECHECK_REMINDERS, { of: 'ALL_CONTESTS' }));

    await runner.drain();

    await expect(getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: job.id }, select: { status: true, changedCount: true } }))
      .resolves.toEqual({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1 });
    const followers = await queuedFollowers();
    expect(followers.map((follower) => [follower.status, follower.dedupeKey?.startsWith('answered:'), follower.trigger])).toEqual([[BackgroundJobStatus.QUEUED, true, JobTrigger.SYSTEM]]);
  });

  it('writes no answered job for a try that lost its claim: the newer attempt\'s answer stands', async () => {
    const { queue, runner } = jobAnsweringOne('LOSES_ITS_CLAIM');
    await asWriteRoute(() => enqueueOne(queue, BackgroundJobType.RECHECK_REMINDERS, { of: 'ALL_CONTESTS' }));

    await runner.drain();

    await expect(queuedFollowers()).resolves.toEqual([]);
  });
});

describe('Activity reads and job results (#1819)', () => {
  const HOUR = 60 * MINUTE;

  async function leagueWithEvent() {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Activity Jobs ${suffix}` } });
    const event = await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026), name: `Activity Jobs Open ${suffix}`, slots: [{ startsAt: new Date() }] });
    return { sportLeague, event };
  }

  afterEach(async () => {
    const prisma = getPrisma();
    // Runs name a Provider row now (#2040), so this suite's runs are told apart by nothing but being here.
    await prisma.providerSyncRun.deleteMany();
    const leagues = await prisma.sportLeague.findMany({ where: { name: { startsWith: 'Activity Jobs ' } }, select: { id: true } });
    const leagueIds = leagues.map((league) => league.id);
    await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
    // Their events' Season slots go with them.
    await deleteTestSportLeagues(prisma, leagueIds);
  });

  it('writes each job\'s scope to its own columns when it is queued, alone or in a batch', async () => {
    const { sportLeague, event } = await leagueWithEvent();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: repository(), currentStart: testCurrentJobStart });

    await asWriteRoute(() => enqueueOne(queue, BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: sportLeague.id }));
    await asWriteRoute(() => queue.enqueueAll([asTestLaidJob(() => queue.request(BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: randomUUID(), sportEventId: event.id, settleAt: new Date().toISOString() }, { dedupeKey: null }))]));

    const rows = await getPrisma().backgroundJob.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((row) => [row.type, row.sportLeagueId, row.sportEventId])).toEqual([
      [BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeague.id, null],
      [BackgroundJobType.SETTLE_SLOT_CONTESTS, null, event.id],
    ]);
  });

  it('answers the job it queued, and the waiting job when its dedupe key is held', async () => {
    const jobs = repository();
    const request = { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('returning'), dedupeKey: 'returning-key', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP };

    const first = await asWriteRoute(() => jobs.enqueueReturning(request));
    const second = await jobs.enqueueReturning(request);

    expect(second.id).toBe(first.id);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(1);
  });

  it('writes the request\'s own job when a worker claims the waiting one between the skipped insert and its read', async () => {
    const plain = repository();
    const request = { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('raced'), dedupeKey: 'raced-key', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP };
    const waiting = await asWriteRoute(() => plain.enqueueReturning(request));
    let claimedBetween = false;
    // A client whose first skipped insert is followed by a worker's claim, which frees the key.
    const racing = getAppPrisma().$extends({
      query: {
        backgroundJob: {
          async createManyAndReturn({ args, query }) {
            const written = await query(args);
            if (written.length === 0 && !claimedBetween) {
              claimedBetween = true;
              await outsideUnitOfWork(() => delivery().claimDue({ now: soonAfterQueued(), limit: 1, leaseUntil: new Date(Date.now() + MINUTE) }));
            }
            return written;
          },
        },
      },
    });

    const client = asAppClient(racing);
    const job = await asWriteRoute(() => integrationOwners(client).jobQueue.backgroundJobs.enqueueReturning(request), client);

    expect(claimedBetween).toBe(true);
    expect(job.id).not.toBe(waiting.id);
    expect(job.status).toBe(BackgroundJobStatus.QUEUED);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(2);
  });

  it('fails loudly rather than answer no job when a worker frees the key between each skipped insert and its read, and another request takes it again', async () => {
    const plain = repository();
    const request = { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('raced-twice'), dedupeKey: 'raced-twice-key', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP };
    await asWriteRoute(() => plain.enqueueReturning(request));
    // After each skipped insert a worker claims the waiting job, which frees the key; after each
    // read that then finds nothing, another request takes the key before this one tries again.
    const racing = getAppPrisma().$extends({
      query: {
        backgroundJob: {
          async createManyAndReturn({ args, query }) {
            const written = await query(args);
            if (written.length === 0) await outsideUnitOfWork(() => delivery().claimDue({ now: soonAfterQueued(), limit: 1, leaseUntil: new Date(Date.now() + MINUTE) }));
            return written;
          },
          async findUnique({ args, query }) {
            const found = await query(args);
            if (found === null) await outsideUnitOfWork(() => plain.enqueueAll([request]));
            return found;
          },
        },
      },
    });

    const client = asAppClient(racing);
    await expect(asWriteRoute(() => integrationOwners(client).jobQueue.backgroundJobs.enqueueReturning(request), client))
      .rejects.toThrow('A SYNC_EVENT_FIELD job was neither written nor found waiting');
  });

  it('queues a job to run at the time its request names, not now', async () => {
    const runAt = new Date(Date.now() + 60 * MINUTE);

    await asWriteRoute(() => repository().enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('later'), runAt, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));

    await expect(getPrisma().backgroundJob.findFirstOrThrow()).resolves.toMatchObject({ runAt });
    await expect(delivery().claimDue({ now: soonAfterQueued(), limit: 5, leaseUntil: new Date(Date.now() + MINUTE) })).resolves.toEqual([]);
  });

  it('deletes nothing and answers 0 when no finished job is older than the cutoff', async () => {
    await asWriteRoute(() => repository().enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('kept'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));

    await expect(repository().deleteBatchCompletedBefore(BackgroundJobStatus.SUCCEEDED, new Date(), 100)).resolves.toBe(0);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(1);
  });

  it('keeps a succeeded job\'s changed count and reported result, with no error type', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('result'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const [claimed] = await delivery().claimDue({ now: soonAfterQueued(), limit: 1, leaseUntil: new Date(Date.now() + MINUTE) });

    await expect(delivery().markSucceeded(expectDefined(claimed), new Date(), { changedCount: 3, result: { created: 3 } })).resolves.toBe(true);

    await expect(getPrisma().backgroundJob.findFirstOrThrow())
      .resolves.toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 3, errorType: null, result: { created: 3 } });
  });

  it('requeues only a FAILED job for a root admin\'s retry: due now, tries reset, lease and finish cleared, payload, trigger and last error kept; two retries at once requeue it once (#2432)', async () => {
    const jobs = repository();
    const payload = syncPayload('retried');
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [claimed] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + MINUTE) });
    await delivery().markFailed(expectDefined(claimed), { error: 'feed down', errorType: JobErrorType.PROVIDER_ERROR, completedAt: now });
    const retryAt = new Date(now.getTime() + MINUTE);

    const [first, second] = await Promise.all([jobs.requeueFailed(claimed.id, retryAt), jobs.requeueFailed(claimed.id, retryAt)]);

    expect([first.outcome, second.outcome].sort()).toEqual(['NOT_FAILED', 'REQUEUED']);
    await expect(getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: claimed.id } })).resolves.toMatchObject({
      status: BackgroundJobStatus.QUEUED, runAt: retryAt, attempts: 0, leaseUntil: null, completedAt: null,
      payload, trigger: TEST_JOB_START.trigger, lastError: 'feed down', errorType: JobErrorType.PROVIDER_ERROR,
    });
    await expect(jobs.requeueFailed(randomUUID(), retryAt)).resolves.toEqual({ outcome: 'NOT_FOUND' });
  });

  it('clears an earlier try\'s error when a retried job succeeds, so Activity shows no stale message (#2432)', async () => {
    const jobs = repository();
    await asWriteRoute(() => jobs.enqueueAll([{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: syncPayload('recovered'), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }]));
    const now = soonAfterQueued();
    const [first] = await delivery().claimDue({ now, limit: 1, leaseUntil: new Date(now.getTime() + MINUTE) });
    await delivery().markRetry(expectDefined(first), { runAt: now, error: 'provider timed out', errorType: JobErrorType.TIMEOUT });
    const [second] = await delivery().claimDue({ now: new Date(now.getTime() + 1000), limit: 1, leaseUntil: new Date(now.getTime() + MINUTE) });

    await delivery().markSucceeded(expectDefined(second), new Date(), { changedCount: 1 });

    await expect(getPrisma().backgroundJob.findFirstOrThrow()).resolves.toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, lastError: null, errorType: null });
  });

  it('lists a league\'s own jobs and its events\' jobs, newest first, inside the window, narrowed by type and status', async () => {
    const { sportLeague, event } = await leagueWithEvent();
    const other = await leagueWithEvent();
    const now = Date.now();
    const at = (hoursAgo: number) => new Date(now - hoursAgo * HOUR);
    const prisma = getPrisma();
    // Each queued as its handler queues it (its scope worked out from its payload), then dated.
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: repository(), currentStart: testCurrentJobStart });
    const queuedAt = async (queued: Promise<{ id: string }>, createdAt: Date, finished = false) => {
      const { id } = await queued;
      await prisma.backgroundJob.update({ where: { id }, data: { createdAt, ...(finished ? { status: BackgroundJobStatus.SUCCEEDED, completedAt: createdAt } : {}) } });
      return { id };
    };
    const settle = (sportEventId: string) => enqueueOneReturning(queue, BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: randomUUID(), sportEventId, settleAt: new Date(now).toISOString() }, { dedupeKey: null });
    const syncLeague = (sportLeagueId: string) => asWriteRoute(() => enqueueOneReturning(queue, BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, { dedupeKey: null }));
    const leagueSync = await queuedAt(syncLeague(sportLeague.id), at(1), true);
    const eventSettle = await queuedAt(settle(event.id), at(2));
    const oldEventSettle = await queuedAt(settle(event.id), at(48));
    await queuedAt(syncLeague(other.sportLeague.id), at(1));
    await queuedAt(settle(other.event.id), at(1));
    await queuedAt(enqueueOneReturning(queue, BackgroundJobType.RECHECK_REMINDERS, { of: 'ALL_CONTESTS' }, { dedupeKey: null }), at(1));
    const window = { createdFrom: at(24), createdTo: at(0) };
    const ofLeague = { id: sportLeague.id, sportEventIds: [event.id] };
    const ids = (found: Array<{ id: string }>) => found.map((job) => job.id);

    await expect(repository().findActivity({ sportLeague: ofLeague, ...window }).then(ids)).resolves.toEqual([leagueSync.id, eventSettle.id]);
    await expect(repository().findActivity({ sportLeague: ofLeague, createdFrom: at(72), createdTo: at(0) }).then(ids))
      .resolves.toEqual([leagueSync.id, eventSettle.id, oldEventSettle.id]);
    await expect(repository().findActivity({ sportEventId: event.id, ...window }).then(ids)).resolves.toEqual([eventSettle.id]);
    await expect(repository().findActivity(window)).resolves.toHaveLength(5);
  });

  it('lists a league with no events by its own jobs alone', async () => {
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const empty = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Activity Jobs Empty ${randomUUID().slice(0, 8)}` } });
    const job = await asWriteRoute(() => enqueueOneReturning(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: repository(), currentStart: testCurrentJobStart }), BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: empty.id }, { dedupeKey: null }));

    await expect(repository().findActivity({ sportLeague: { id: empty.id, sportEventIds: [] }, createdFrom: new Date(Date.now() - HOUR), createdTo: new Date(Date.now() + HOUR) }))
      .resolves.toEqual([expect.objectContaining({ id: job.id, sportLeagueId: empty.id })]);
  });

  it('finds only the sync runs the named jobs ran, leaving out a run with no job, and answers none for no jobs', async () => {
    const job = await getPrisma().backgroundJob.create({ data: { type: 'SYNC_EVENT_FIELD', trigger: JobTrigger.SYSTEM, startedAs: 'FOLLOW_UP', payload: {} } });
    const runs = asWriteRouteCalls(integrationOwners().ingestion.providerSyncRuns);
    const mine = await seedSyncRun(runs, {
      providerCode: ProviderCode.BALLDONTLIE, ...SCHEDULED_SCORES_RUN, backgroundJobId: job.id,
      status: 'COMPLETED', startedAt: null, completedAt: null, ...syncRunOutcome(),
    });
    await seedSyncRun(runs, { providerCode: ProviderCode.BALLDONTLIE, ...SCHEDULED_SCORES_RUN, status: 'COMPLETED', startedAt: null, completedAt: null, ...syncRunOutcome() });

    await expect(runs.findByBackgroundJobIds([job.id])).resolves.toEqual([expect.objectContaining({ id: mine.id, backgroundJobId: job.id })]);
    await expect(runs.findByBackgroundJobIds([])).resolves.toEqual([]);
  });

  it('finds the job\'s SUBMITTED run of a kind, and its IN_PROGRESS runs earliest first, leaving out its runs in another status or of another kind and another job\'s', async () => {
    const jobRow = () => getPrisma().backgroundJob.create({ data: { type: 'SYNC_EVENT_FIELD', trigger: JobTrigger.SYSTEM, startedAs: 'FOLLOW_UP', payload: {} } });
    const [job, otherJob] = [await jobRow(), await jobRow()];
    const runs = asWriteRouteCalls(integrationOwners().ingestion.providerSyncRuns);
    const run = (backgroundJobId: string, status: 'SUBMITTED' | 'IN_PROGRESS' | 'COMPLETED', kind: 'SCORES' | 'FIELD' = 'SCORES') => seedSyncRun(runs, {
      providerCode: ProviderCode.BALLDONTLIE, ...SCHEDULED_SCORES_RUN, kind, backgroundJobId, status, startedAt: null, completedAt: null, ...syncRunOutcome(),
    });
    const submitted = await run(job.id, 'SUBMITTED');
    const [first, second] = [await run(job.id, 'IN_PROGRESS'), await run(job.id, 'IN_PROGRESS', 'FIELD')];
    await getPrisma().providerSyncRun.update({ where: { id: second.id }, data: { createdAt: new Date(first.createdAt.getTime() - HOUR) } });
    await run(job.id, 'COMPLETED');
    await run(otherJob.id, 'IN_PROGRESS');
    await run(otherJob.id, 'SUBMITTED', 'FIELD');

    await expect(runs.findSubmittedOfJob(job.id, 'SCORES')).resolves.toMatchObject({ id: submitted.id, backgroundJobId: job.id, status: 'SUBMITTED' });
    await expect(runs.findSubmittedOfJob(job.id, 'FIELD')).resolves.toBeNull();
    expect((await runs.findInProgressOfJob(job.id)).map((found) => found.id)).toEqual([second.id, first.id]);
    await expect(runs.findInProgressOfJob(randomUUID())).resolves.toEqual([]);
  });

  it('PrismaProviderSyncRunRepository.findInProgressOfJob sends the same statements for 2 runs as for 20', async () => {
    const runs = asWriteRouteCalls(integrationOwners().ingestion.providerSyncRuns);
    await expectSameStatementCount({
      seed: async (rows) => {
        const job = await getPrisma().backgroundJob.create({ data: { type: 'SYNC_EVENT_FIELD', trigger: JobTrigger.SYSTEM, startedAs: 'FOLLOW_UP', payload: {} } });
        for (let index = 0; index < rows; index += 1) {
          await seedSyncRun(runs, { providerCode: ProviderCode.BALLDONTLIE, ...SCHEDULED_SCORES_RUN, backgroundJobId: job.id, status: 'IN_PROGRESS', startedAt: null, completedAt: null, ...syncRunOutcome() });
        }
        return job.id;
      },
      call: (jobId) => runs.findInProgressOfJob(jobId),
      rowsShown: (found) => found.length,
    });
  });
});

describe('manual sync runs and their job (#1441)', () => {
  const run = (order: number) => ({
    providerCode: ProviderCode.BALLDONTLIE,
    sport: Sport.GOLF,
    ...SCHEDULED_SCORES_RUN,
    status: 'SUBMITTED' as const,
    startedAt: null,
    completedAt: null,
    ...syncRunOutcome({ stats: { order } }),
  });

  // Every run is keyed to the one Provider row (#2040), so the suite's runs are told apart by clearing them.
  beforeEach(async () => {
    await getPrisma().providerSyncRun.deleteMany();
  });
  afterEach(async () => {
    await getPrisma().providerSyncRun.deleteMany();
  });

  it('writes the runs, in the order given, and the job naming them in one transaction', async () => {
    const sportEventId = randomUUID();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: repository(), currentStart: testCurrentJobStart });

    const runs = await integrationOwners().ingestion.providerSyncRuns.createWithJob(
      [run(1), run(2)],
      (written) => asTestLaidJob(() => queue.request(BackgroundJobType.SYNC_EVENT_FIELD, { of: EventSyncOf.SUBMITTED_RUN, sportEventId, syncRunId: written[0].id }, { dedupeKey: null })),
    );

    expect(runs.map((written) => written.stats)).toEqual([{ order: 1 }, { order: 2 }]);
    const job = await getPrisma().backgroundJob.findFirstOrThrow();
    expect(job).toMatchObject({ type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED });
    expect(job.payload).toEqual({ of: EventSyncOf.SUBMITTED_RUN, sportEventId, syncRunId: runs[0].id });
    await expect(integrationOwners().ingestion.providerSyncRuns.findManyByIds(runs.map((written) => written.id)))
      .resolves.toHaveLength(2);
  });

  it('writes neither the runs nor a job when the job cannot be built', async () => {
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: repository(), currentStart: testCurrentJobStart });

    await expect(integrationOwners().ingestion.providerSyncRuns.createWithJob(
      [run(1)],
      () => queue.request(BackgroundJobType.SYNC_EVENT_FIELD, { of: EventSyncOf.OWN_RUN, sportEventId: 'not-an-event-id' }, { dedupeKey: null }),
    )).rejects.toThrow(/Invalid SYNC_EVENT_FIELD job payload/);

    await expect(getPrisma().providerSyncRun.count()).resolves.toBe(0);
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(0);
  });
});
