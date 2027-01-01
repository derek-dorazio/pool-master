/**
 * Unit tests for EventLifecycleScheduler (pool-master-k6q / plans/124 §3.6, #2913): on the clock it
 * queues one ACTIVATE_EVENT_CONTESTS job per event with a contest at its cutoff, and takes nothing
 * live itself.
 *
 * Coverage:
 *   - The sweep reads its events from the port with its clock and the contest statuses the job
 *     reads at a cutoff. Which events the port answers (under way or past their start, held or
 *     not, covered by such a contest) is its contract, asserted against Postgres in
 *     sport-event-repositories.integration.ts.
 *   - No event moves on the clock: every event plays Season slots, and it starts and completes
 *     when its slots do (#2013, slot-status-service.test.ts).
 *   - One waiting job per event: a second sweep before it runs queues nothing more.
 *   - What the job does with an event is event-lifecycle-service.test.ts's, and the whole path
 *     against Postgres is lifecycle-sweep.integration.ts's.
 */
import { JobSchedule, JobStartedAs, BackgroundJobType, ContestStatus, type SportEvent } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { EventLifecycleScheduler } from '../../../packages/core-api/src/modules/events/event-lifecycle-scheduler';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { inMemoryBackgroundJobs, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { heldElsewhere, heldHere } from '../../support/job-locks';
import type { JobLock } from '../../../packages/core-api/src/core/job-lock';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

/** An in-memory store holding the given events, each one the cutoff read answers unless `uncovered`, in the order given. */
function sweepOver(events: Array<Partial<SportEvent> & { uncovered?: boolean }>, options: { now: Date; jobLock?: JobLock } = { now: new Date('2026-06-02T13:00:00.000Z') }) {
  const store = new InMemorySportEvents();
  for (const { uncovered, ...event } of events) {
    store.addEvent(event);
    if (!uncovered && event.id) store.coveredAtCutoff.add(event.id);
  }
  const jobRows = inMemoryBackgroundJobs();
  const logger = fakeLogger();
  const scheduler = runnableSweep((sweeps) => new EventLifecycleScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    sportEvents: store.sportEventRepo(),
    jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.EVENT_LIFECYCLE),
    jobLock: options.jobLock ?? heldHere(),
    logger,
    now: () => options.now,
  }));
  const goLiveJobs = () => jobRows.rows
    .filter((row) => row.type === BackgroundJobType.ACTIVATE_EVENT_CONTESTS)
    .map((row) => row.payload);
  return { scheduler, store, goLiveJobs, logger };
}

describe('EventLifecycleScheduler.runSweep queues one go-live job per event with a contest at its cutoff (#2913)', () => {
  it('queues a job for each event the cutoff read answers, none for one it leaves out, and moves no event', async () => {
    const sweep = sweepOver([
      { id: 'evt-live', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z') },
      { id: 'evt-due', status: 'SCHEDULED', startDate: new Date('2026-06-02T00:00:00.000Z') },
      { id: 'evt-ahead', status: 'SCHEDULED', startDate: new Date('2026-06-09T00:00:00.000Z'), uncovered: true },
    ]);

    await sweep.scheduler.runSweep();

    expect(sweep.goLiveJobs()).toEqual([{ sportEventId: 'evt-live' }, { sportEventId: 'evt-due' }]);
    expect(sweep.store.events.map((event) => event.status)).toEqual(['IN_PROGRESS', 'SCHEDULED', 'SCHEDULED']);
  });

  it('queues nothing more for an event whose job has not run yet when the next sweep comes', async () => {
    const sweep = sweepOver([{ id: 'evt-live', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z') }]);

    await sweep.scheduler.runSweep();
    await sweep.scheduler.runSweep();

    expect(sweep.goLiveJobs()).toEqual([{ sportEventId: 'evt-live' }]);
  });

  it('queues no job for an event the cutoff read leaves out, under way as it is', async () => {
    const sweep = sweepOver([{ id: 'evt-live', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z'), uncovered: true }]);

    await sweep.scheduler.runSweep();

    expect(sweep.goLiveJobs()).toEqual([]);
  });

  it('asks the port with the sweep\'s clock and the contest statuses the job reads at a cutoff, open and draft', async () => {
    const findIdsWithContestsAtCutoff = jest.fn().mockResolvedValue([]);
    const sweptAt = new Date('2026-06-02T13:00:00.000Z');
    const scheduler = runnableSweep((sweeps) => new EventLifecycleScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps,
      unitOfWork: passThroughUnitOfWork,
      sportEvents: { findIdsWithContestsAtCutoff },
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart }), JobSchedule.EVENT_LIFECYCLE),
      jobLock: heldHere(),
      logger: fakeLogger(),
      now: () => sweptAt,
    }));

    await scheduler.runSweep();

    expect(findIdsWithContestsAtCutoff).toHaveBeenCalledWith(sweptAt, [ContestStatus.OPEN, ContestStatus.DRAFT], [ContestStatus.OPEN]);
  });

  it('keeps queueing an IN_PROGRESS event\'s job past its own end date, since it completes when its slots do, not on the clock', async () => {
    const sweep = sweepOver(
      [{ id: 'evt-2', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z'), endDate: new Date('2026-06-02T20:00:00.000Z') }],
      { now: new Date('2026-07-01T00:00:00.000Z') },
    );

    await sweep.scheduler.runSweep();

    expect(sweep.goLiveJobs()).toEqual([{ sportEventId: 'evt-2' }]);
  });

  it('queues the job for a held event too, since the hold stops only the event\'s status (#2642)', async () => {
    const sweep = sweepOver([
      { id: 'held-scheduled', status: 'SCHEDULED', autoLifecycleEnabled: false, startDate: new Date('2026-06-01T00:00:00.000Z') },
      { id: 'held-live', status: 'IN_PROGRESS', autoLifecycleEnabled: false, startDate: new Date('2026-05-30T00:00:00.000Z') },
    ]);

    await sweep.scheduler.runSweep();

    expect(sweep.goLiveJobs()).toEqual([{ sportEventId: 'held-scheduled' }, { sportEventId: 'held-live' }]);
  });

  it('sweeps on the real clock and without a logger when none is given, still queueing an event under way', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'evt-live', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z') });
    store.coveredAtCutoff.add('evt-live');
    const jobRows = inMemoryBackgroundJobs();
    const scheduler = runnableSweep((sweeps) => new EventLifecycleScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps, now: () => new Date(),
      unitOfWork: passThroughUnitOfWork,
      sportEvents: store.sportEventRepo(),
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.EVENT_LIFECYCLE),
      jobLock: heldHere(),
    }));

    await scheduler.runSweep();
    scheduler.start();
    scheduler.stop();

    expect(jobRows.rows.map((row) => row.payload)).toEqual([{ sportEventId: 'evt-live' }]);
  });

  it('start() and stop() are idempotent and clear the interval timer', () => {
    jest.useFakeTimers();
    try {
      const { scheduler } = sweepOver([]);

      scheduler.start();
      scheduler.start();
      expect(jest.getTimerCount()).toBe(1);

      scheduler.stop();
      scheduler.stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('EventLifecycleScheduler.runSweep across server tasks (#1159)', () => {
  const due = [{ id: 'evt-1', status: 'SCHEDULED' as const, startDate: new Date('2026-06-01T00:00:00.000Z') }];

  it('queues no job when another server task holds the sweep lock', async () => {
    const jobLock = heldElsewhere();
    const sweep = sweepOver(due, { now: new Date('2026-06-01T13:00:00.000Z'), jobLock });

    await sweep.scheduler.runSweep();

    expect(jobLock.keys).toEqual(['event-lifecycle-sweep']);
    expect(sweep.goLiveJobs()).toEqual([]);
  });

  it('logs a sweep whose read fails rather than leaving the timer an unhandled rejection', async () => {
    const logger = fakeLogger();
    const scheduler = runnableSweep((sweeps) => new EventLifecycleScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps,
      unitOfWork: passThroughUnitOfWork,
      sportEvents: { findIdsWithContestsAtCutoff: jest.fn().mockRejectedValue(new Error('db down')) },
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart }), JobSchedule.EVENT_LIFECYCLE),
      jobLock: heldHere(),
      logger,
      now: () => new Date('2026-06-01T13:00:00.000Z'),
    }));

    await expect(scheduler.runSweep()).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith({ action: 'lockedSweep.failed', data: { lockKey: 'event-lifecycle-sweep', error: 'db down' } }, 'The event lifecycle sweep failed');
  });
});
