/**
 * Unit tests for EventLifecycleScheduler (pool-master-k6q / plans/124 §3.6) —
 * which calls
 * EventLifecycleService.activateContestsPastCutoff on the clock.
 *
 * Coverage:
 *   - The sweep reads its candidates from the port. Which events are candidates
 *     (SCHEDULED/IN_PROGRESS, held or not) is the
 *     port's contract, asserted against Postgres in
 *     sport-event-repositories.integration.ts.
 *   - No event moves on the clock: every event plays Season slots, and it starts and completes
 *     when its slots do (#2013, slot-status-service.test.ts). The clock takes its contests live
 *     at their cutoffs, a held event's too (#2642).
 *   - Nothing is read before an event's start.
 *   - A POSTPONED event's contests follow its start, each sweep.
 *   - One event's failure does not stop the sweep from processing the rest.
 */
import type { SportEvent } from '@poolmaster/shared/domain';
import { EventLifecycleScheduler } from '../../../packages/core-api/src/modules/events/event-lifecycle-scheduler';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { fakeLogger } from '../../support/fake-logger';
import { heldElsewhere, heldHere } from '../../support/job-locks';

interface Candidate {
  event: Partial<SportEvent>;
}

/** An in-memory store holding the given candidates, and the port over it. */
function storeWith(candidates: Candidate[]) {
  const store = new InMemorySportEvents();
  for (const candidate of candidates) store.addEvent(candidate.event);
  return { store, sportEvents: store.sportEventRepo() };
}

describe('pool-master-k6q — EventLifecycleScheduler.runSweep', () => {
  it('never starts a scheduled event covering a slot on the clock, however far past its start: it starts when its slots do, and the sweep takes its contests past their cutoff live instead (#2013)', async () => {
    const { sportEvents } = storeWith([{ event: { id: 'evt-1', status: 'SCHEDULED', startDate: new Date('2026-06-01T00:00:00.000Z') } }]);
    const eventLifecycleService = { activateContestsPastCutoff: jest.fn().mockResolvedValue(1) };
    const sweptAt = new Date('2026-06-08T13:00:00.000Z');
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger: fakeLogger(), now: () => sweptAt });

    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-1' }), sweptAt);
  });

  it('reads nothing for a scheduled event covering a slot before its start, since no contest window on it opens earlier, so a future week costs a sweep nothing', async () => {
    const { sportEvents } = storeWith([{ event: { id: 'evt-1', status: 'SCHEDULED', startDate: new Date('2026-06-09T00:00:00.000Z') } }]);
    const eventLifecycleService = { activateContestsPastCutoff: jest.fn().mockResolvedValue(0) };
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger: fakeLogger(), now: () => new Date('2026-06-02T13:00:00.000Z') });

    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).not.toHaveBeenCalled();
  });

  it('keeps taking an IN_PROGRESS event\'s contests live past its own end date, since it completes when its slots do, not on the clock', async () => {
    const { sportEvents } = storeWith([
      {
        event: { id: 'evt-2', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z'), endDate: new Date('2026-06-02T20:00:00.000Z') },
      },
    ]);
    const eventLifecycleService = { activateContestsPastCutoff: jest.fn().mockResolvedValue(0) };
    const sweptAt = new Date('2026-07-01T00:00:00.000Z');
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger: fakeLogger(), now: () => sweptAt });

    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-2' }), sweptAt);
  });

  it('pool-master-k6q start() and stop() are idempotent and clear the interval timer', () => {
    jest.useFakeTimers();
    const { sportEvents } = storeWith([]);
    const eventLifecycleService = { activateContestsPastCutoff: jest.fn().mockResolvedValue(0) };
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger: fakeLogger() });

    scheduler.start();
    scheduler.start();
    expect(jest.getTimerCount()).toBe(1);

    scheduler.stop();
    scheduler.stop();
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });
});

describe('EventLifecycleScheduler and an event whose automatic lifecycle is held (#2642)', () => {
  it('still takes the contests of a held event live at their cutoff, since the hold stops only the event\'s status', async () => {
    const { sportEvents } = storeWith([
      { event: { id: 'held-scheduled', status: 'SCHEDULED', autoLifecycleEnabled: false, startDate: new Date('2026-06-01T00:00:00.000Z') } },
      { event: { id: 'held-live', status: 'IN_PROGRESS', autoLifecycleEnabled: false, startDate: new Date('2026-05-30T00:00:00.000Z') } },
    ]);
    const eventLifecycleService = { activateContestsPastCutoff: jest.fn().mockResolvedValue(1) };
    const sweptAt = new Date('2026-06-01T13:00:00.000Z');
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger: fakeLogger(), now: () => sweptAt });

    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledWith(expect.objectContaining({ id: 'held-scheduled' }), sweptAt);
    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledWith(expect.objectContaining({ id: 'held-live' }), sweptAt);
  });
});

describe('EventLifecycleScheduler and a contest whose cutoff comes mid-event (#721)', () => {
  it('asks the lifecycle to start the contests past their cutoff on every sweep of an event covering a slot that is in progress or past its start, with the sweep\'s clock, and moves no event', async () => {
    const { sportEvents } = storeWith([
      { event: { id: 'evt-live', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z') } },
      { event: { id: 'evt-due', status: 'SCHEDULED', startDate: new Date('2026-06-02T00:00:00.000Z') } },
      { event: { id: 'evt-ahead', status: 'SCHEDULED', startDate: new Date('2026-06-09T00:00:00.000Z') } },
    ]);
    const eventLifecycleService = {
      activateContestsPastCutoff: jest.fn().mockResolvedValue(0),
    };
    const sweptAt = new Date('2026-06-02T13:00:00.000Z');
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger: fakeLogger(), now: () => sweptAt });

    await scheduler.runSweep();
    await scheduler.runSweep();

    // Each contest's window decides: one on a scheduled event's slot can be past its first game (#2013).
    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledTimes(4);
    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-live' }), sweptAt);
    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-due' }), sweptAt);
    expect(eventLifecycleService.activateContestsPastCutoff).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-ahead' }), expect.any(Date));
  });

  it('logs a failed activation and still sweeps the next event', async () => {
    const { sportEvents } = storeWith([
      { event: { id: 'evt-fails', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z') } },
      { event: { id: 'evt-next', status: 'IN_PROGRESS', startDate: new Date('2026-06-01T00:00:00.000Z') } },
    ]);
    const eventLifecycleService = {
      activateContestsPastCutoff: jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(undefined),
    };
    const logger = fakeLogger();
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger, now: () => new Date('2026-06-02T13:00:00.000Z') });

    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: 'evt-next' }), expect.any(Date));
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ sportEventId: 'evt-fails', error: 'boom' }), expect.any(String));
  });

  it('queues no email: the clock-driven emails sweep on timers of their own, so a sweep only takes contests live', async () => {
    const { sportEvents } = storeWith([
      { event: { id: 'evt-1', status: 'SCHEDULED', startDate: new Date('2026-06-01T00:00:00.000Z') } },
    ]);
    const eventLifecycleService = { activateContestsPastCutoff: jest.fn() };
    const keys: string[] = [];
    const jobLock = { runExclusive: async (key: string, work: () => Promise<void>) => { keys.push(key); await work(); return true; } };
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock, logger: fakeLogger(), now: () => new Date('2026-06-01T13:00:00.000Z') });

    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledTimes(1);
    expect(keys).toEqual(['event-lifecycle-sweep']);
  });
});

describe('EventLifecycleScheduler.runSweep across server tasks (#1159)', () => {
  const due = (): Candidate[] => [{
    event: { id: 'evt-1', status: 'SCHEDULED', startDate: new Date('2026-06-01T00:00:00.000Z') },
  }];
  const now = () => new Date('2026-06-01T13:00:00.000Z');
  const lifecycle = () => ({ activateContestsPastCutoff: jest.fn().mockResolvedValue(0) });

  it('takes no contest live when another server task holds the sweep lock', async () => {
    const { sportEvents } = storeWith(due());
    const eventLifecycleService = lifecycle();
    const jobLock = heldElsewhere();
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock, logger: fakeLogger(), now });

    await scheduler.runSweep();

    expect(jobLock.keys).toEqual(['event-lifecycle-sweep']);
    expect(eventLifecycleService.activateContestsPastCutoff).not.toHaveBeenCalled();
  });

  it('skips a sweep that comes due while the previous sweep is still running, and sweeps again after it ends', async () => {
    const { sportEvents } = storeWith(due());
    let finishFirst!: () => void;
    const eventLifecycleService = lifecycle();
    eventLifecycleService.activateContestsPastCutoff.mockImplementationOnce(
      () => new Promise<number>((resolve) => { finishFirst = () => resolve(0); }),
    );
    const logger = fakeLogger();
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService, jobLock: heldHere(), logger, now });

    const first = scheduler.runSweep();
    await new Promise((resolve) => setImmediate(resolve));
    await scheduler.runSweep();

    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith({ action: 'lockedSweep.overlap', data: { lockKey: 'event-lifecycle-sweep' } }, expect.stringContaining('previous one is still running'));

    finishFirst();
    await first;
    await scheduler.runSweep();
    expect(eventLifecycleService.activateContestsPastCutoff).toHaveBeenCalledTimes(2);
  });

  it('logs a sweep whose candidate read fails rather than leaving the timer an unhandled rejection', async () => {
    const sportEvents = { findAutoLifecycleCandidates: jest.fn().mockRejectedValue(new Error('db down')) };
    const logger = fakeLogger();
    const scheduler = new EventLifecycleScheduler({ sportEvents, eventLifecycleService: lifecycle(), jobLock: heldHere(), logger, now });

    await expect(scheduler.runSweep()).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith({ action: 'lockedSweep.failed', data: { lockKey: 'event-lifecycle-sweep', error: 'db down' } }, 'The event lifecycle sweep failed');
  });
});
