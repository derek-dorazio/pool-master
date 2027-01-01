import { JobSchedule, JobStartedAs, BackgroundJobStatus, BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import {
  BackgroundJobQueue,
  InvalidBackgroundJobPayloadError,
  NO_JOBS_FOR_WRITE,
  combineJobsForWrite,
  type BackgroundJobPayload,
} from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { enqueueOne, enqueueOneReturning } from '../../support/enqueue-one';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

type SyncPayload = BackgroundJobPayload<typeof BackgroundJobType.SYNC_EVENT_FIELD>;

const PAYLOAD: SyncPayload = {
  of: EventSyncOf.SUBMITTED_RUN,
  sportEventId: '00000000-0000-4000-8000-0000000000e1',
  syncRunId: '00000000-0000-4000-8000-000000000001',
};

function setup() {
  const jobs = inMemoryBackgroundJobs();
  // The queue is the unit here: what started its jobs is an input it is given.
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => TEST_JOB_START });
  const runner = { wake: jest.fn() };
  queue.wakes(runner);
  return { jobs, queue, runner };
}

describe('background job queue (#1440)', () => {
  it('queues a job with a valid payload, due at once, and wakes the runner', async () => {
    const { jobs, queue, runner } = setup();

    await expect(enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD)).resolves.toBe(true);

    expect(jobs.rows).toEqual([expect.objectContaining({
      type: BackgroundJobType.SYNC_EVENT_FIELD,
      payload: PAYLOAD,
      status: BackgroundJobStatus.QUEUED,
      attempts: 0,
    })]);
    expect(runner.wake).toHaveBeenCalledTimes(1);
  });

  it('refuses a payload that fails its type\'s schema where it is made, writing nothing and waking nothing', async () => {
    const { jobs, queue, runner } = setup();
    const bad = { ...PAYLOAD, syncRunId: 'not-a-uuid' };

    await expect(enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, bad)).rejects.toBeInstanceOf(InvalidBackgroundJobPayloadError);
    expect(() => queue.request(BackgroundJobType.SYNC_EVENT_FIELD, { ...PAYLOAD, sportEventId: '' }, { dedupeKey: null }))
      .toThrow(/Invalid SYNC_EVENT_FIELD job payload/);

    expect(jobs.rows).toEqual([]);
    expect(runner.wake).not.toHaveBeenCalled();
  });

  it('coalesces a second enqueue with the dedupe key a job waiting for its first try holds into that one job', async () => {
    const { jobs, queue } = setup();

    await expect(enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'sync:event-1' })).resolves.toBe(true);
    await expect(enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'sync:event-1' })).resolves.toBe(false);
    await expect(enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'sync:event-2' })).resolves.toBe(true);

    expect(jobs.rows.map((row) => row.dedupeKey)).toEqual(['sync:event-1', 'sync:event-2']);
  });

  it('builds a checked job for another write\'s transaction without writing it, keeping its run time and key', () => {
    const { jobs, queue, runner } = setup();
    const runAt = new Date('2026-11-07T12:05:00.000Z');

    const request = queue.request(BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { runAt, dedupeKey: 'sync:event-1' });

    expect(request).toEqual({ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: PAYLOAD, sportEventId: PAYLOAD.sportEventId, runAt, dedupeKey: 'sync:event-1', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP });
    expect(jobs.rows).toEqual([]);
    expect(runner.wake).not.toHaveBeenCalled();
    queue.queued();
    expect(runner.wake).toHaveBeenCalledTimes(1);
  });
});

describe('jobs a write carries (#1466)', () => {
  it('combines several writes\' jobs in order, and wakes each one\'s runner once the write commits', () => {
    const first = { jobs: [{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: 'a', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }], queued: jest.fn() };
    const second = { jobs: [{ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: 'b', start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }], queued: jest.fn() };

    const combined = combineJobsForWrite(first, NO_JOBS_FOR_WRITE, second);

    expect(combined.jobs.map((job) => job.payload)).toEqual(['a', 'b']);
    expect(first.queued).not.toHaveBeenCalled();
    combined.queued();
    expect(first.queued).toHaveBeenCalledTimes(1);
    expect(second.queued).toHaveBeenCalledTimes(1);
  });

  it('carries no job, and its wake does nothing, for a write that needs none', () => {
    expect(NO_JOBS_FOR_WRITE.jobs).toEqual([]);
    expect(() => { NO_JOBS_FOR_WRITE.queued(); }).not.toThrow();
  });

  it('scopes each job to the event or sport league its payload names, so Activity can filter on them (#1819)', () => {
    const { queue } = setup();
    const sportEventId = '00000000-0000-4000-8000-0000000000e1';
    const sportLeagueId = '00000000-0000-4000-8000-0000000000a1';
    const scopeOf = (request: BackgroundJobRequest) => ({ sportEventId: request.sportEventId, sportLeagueId: request.sportLeagueId });
    const onEvent = { sportEventId, sportLeagueId: undefined };
    const onNothing = { sportEventId: undefined, sportLeagueId: undefined };

    expect(scopeOf(queue.request(BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: 'slot-1', sportEventId, settleAt: '2026-11-07T12:00:00.000Z' }, { dedupeKey: null }))).toEqual(onEvent);
    expect(scopeOf(queue.request(BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, { dedupeKey: null })))
      .toEqual({ sportEventId: undefined, sportLeagueId });
    // A contest's results email may span several events, so it names none.
    expect(scopeOf(queue.request(BackgroundJobType.CONTEST_SETTLED_EMAILS, { contestId: 'contest-1' }, { dedupeKey: null }))).toEqual(onNothing);
    // An event sync names PoolMaster's event, which its payload always holds (#2009).
    expect(scopeOf(queue.request(BackgroundJobType.SYNC_EVENT_FIELD, { of: EventSyncOf.OWN_RUN, sportEventId }, { dedupeKey: null }))).toEqual(onEvent);
    expect(scopeOf(queue.request(BackgroundJobType.SYNC_EVENT_SCORES, { of: EventSyncOf.OWN_RUN, sportEventId }, { dedupeKey: null }))).toEqual(onEvent);
  });

  it('answers the job it queued, or the waiting job holding the same dedupe key, and wakes the runner either way (#1819)', async () => {
    const { jobs, queue, runner } = setup();

    const first = await enqueueOneReturning(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'one-sync' });
    const second = await enqueueOneReturning(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'one-sync' });

    expect(second.id).toBe(first.id);
    expect(first).toMatchObject({ type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: PAYLOAD });
    expect(jobs.rows).toHaveLength(1);
    expect(runner.wake).toHaveBeenCalledTimes(2);
  });
  it('answers a new job for each enqueue with no options, since without a dedupe key nothing coalesces', async () => {
    const { jobs, queue } = setup();

    const first = await enqueueOneReturning(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD);
    const second = await enqueueOneReturning(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD);

    expect(first).toMatchObject({ status: BackgroundJobStatus.QUEUED, payload: PAYLOAD });
    expect(second.id).not.toBe(first.id);
    expect(jobs.rows).toHaveLength(2);
  });
});

describe('a root admin\'s retry of a failed job (#2432)', () => {
  it('queues a FAILED job again, due now with its tries reset, keeping its payload and last error, and wakes the runner once', async () => {
    const { jobs, queue, runner } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD);
    runner.wake.mockClear();
    const [row] = jobs.rows;
    Object.assign(row, { status: BackgroundJobStatus.FAILED, attempts: 4, lastError: 'feed down', completedAt: new Date('2026-12-05T00:00:00Z') });

    const requeue = await queue.requeueFailed(row.id);

    expect(requeue.outcome).toBe('REQUEUED');
    expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 0, payload: PAYLOAD, lastError: 'feed down', completedAt: undefined });
    expect(runner.wake).toHaveBeenCalledTimes(1);
  });

  it('wakes nothing when the job is not FAILED or does not exist', async () => {
    const { jobs, queue, runner } = setup();
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD);
    runner.wake.mockClear();

    await expect(queue.requeueFailed(jobs.rows[0].id)).resolves.toEqual({ outcome: 'NOT_FAILED' });
    await expect(queue.requeueFailed('00000000-0000-4000-8000-00000000ffff')).resolves.toEqual({ outcome: 'NOT_FOUND' });
    expect(runner.wake).not.toHaveBeenCalled();
  });
});

describe('what started a job is stated by the door that queued it (#4529)', () => {
  const startsOf = (jobs: ReturnType<typeof inMemoryBackgroundJobs>) => jobs.rows.map((row) => [row.trigger, row.startedAs]);

  it('stores a job queued through a schedule\'s door as a run of that schedule, through a person\'s door as their own request and through the rest as a follow-up, under one trigger', async () => {
    const { jobs, queue } = setup();

    await enqueueOne(scheduleDoorOf(queue, JobSchedule.SYNC_TICK), BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'tick' });
    await enqueueOne(queue.as(JobStartedAs.OWN_REQUEST), BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'sync now' });
    await enqueueOne(queue, BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'change' });

    expect(startsOf(jobs)).toEqual([
      [TEST_JOB_START.trigger, JobStartedAs.SCHEDULE_RUN],
      [TEST_JOB_START.trigger, JobStartedAs.OWN_REQUEST],
      [TEST_JOB_START.trigger, JobStartedAs.FOLLOW_UP],
    ]);
  });

  it('states what started a job when its request is made, so a request written through another door keeps its own answer', async () => {
    const { jobs, queue } = setup();
    const request = scheduleDoorOf(queue, JobSchedule.SYNC_TICK).request(BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: null });

    await queue.enqueueAll([request]);

    expect(startsOf(jobs)).toEqual([[TEST_JOB_START.trigger, JobStartedAs.SCHEDULE_RUN]]);
  });

  it('refuses, through a schedule\'s door, a job type that schedule does not say it queues, writing nothing', () => {
    const { jobs, queue } = setup();
    const autoRelease = scheduleDoorOf(queue, JobSchedule.SPORT_EVENT_AUTO_RELEASE);

    expect(() => autoRelease.request(BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: null })).toThrow('The SPORT_EVENT_AUTO_RELEASE schedule does not queue SYNC_EVENT_FIELD jobs');
    expect(jobs.rows).toEqual([]);
  });

  it('wakes the one runner whichever door a job came through', async () => {
    const { queue, runner } = setup();

    await enqueueOne(scheduleDoorOf(queue, JobSchedule.SYNC_TICK), BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'tick' });
    await enqueueOne(queue.as(JobStartedAs.OWN_REQUEST), BackgroundJobType.SYNC_EVENT_FIELD, PAYLOAD, { dedupeKey: 'sync now' });

    expect(runner.wake).toHaveBeenCalledTimes(2);
  });
});
