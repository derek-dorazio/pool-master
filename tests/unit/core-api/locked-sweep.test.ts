/**
 * A recurring sweep that runs on the one server task holding its job lock (#1159), never overlaps
 * itself, has a read memo per run (#1200) and survives a failure. The event lifecycle sweep and
 * each clock-driven email kind (#845) run on one.
 */
import { lockedSweeps, type LockedSweepOptions } from '../../../packages/core-api/src/core/locked-sweep';
import { JobLockKey } from '../../../packages/core-api/src/core/job-lock';
import { memoizedRead, ReadMemoKey } from '../../../packages/core-api/src/core/request-read-memo';
import { JobStarts } from '../../../packages/core-api/src/core/job-start';
import { JobTrigger, type JobStart } from '@poolmaster/shared/domain';
import { fakeLogger } from '../../support/fake-logger';
import { heldElsewhere, heldHere } from '../../support/job-locks';
import { asPrismaClient } from '../../support/prisma-double';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { TEST_TUNING } from '../../support/system-config';

const INTERVAL_MS = 60 * 1000;

/** The scope the sweeps under test open, as the app's composition root hands it to `lockedSweeps`. */
const starts = new JobStarts();

function lockedSweep(work: () => Promise<void>, options: Partial<LockedSweepOptions> = {}) {
  return lockedSweeps(starts, { recheckMs: TEST_TUNING.checkEvery.fastMs })({
    unitOfWork: passThroughUnitOfWork,
    lockKey: JobLockKey.NIGHTLY_CLEANUP,
    jobLock: heldHere(),
    intervalMs: INTERVAL_MS,
    label: 'test sweep',
    logger: fakeLogger(),
    ...options,
  }, work);
}

describe('LockedSweep', () => {
  it('runs its work as SCHEDULE, so every job the sweep queues records the schedule (#1861)', async () => {
    let start: JobStart | undefined;

    await lockedSweep(async () => { start = starts.current(); }).run();

    expect(start).toEqual({ trigger: JobTrigger.SCHEDULE });
  });

  it('runs its work under its lock', async () => {
    const keys: string[] = [];
    const work = jest.fn(async () => undefined);
    const jobLock = { runExclusive: async (key: string, run: () => Promise<void>) => { keys.push(key); await run(); return true; } };

    await lockedSweep(work, { jobLock }).run();

    expect(work).toHaveBeenCalledTimes(1);
    expect(keys).toEqual([JobLockKey.NIGHTLY_CLEANUP]);
  });

  it('does no work, and logs at debug, when another server task holds the lock', async () => {
    const work = jest.fn(async () => undefined);
    const logger = fakeLogger();

    await lockedSweep(work, { jobLock: heldElsewhere(), logger }).run();

    expect(work).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith({ action: 'lockedSweep.heldElsewhere', data: { lockKey: JobLockKey.NIGHTLY_CLEANUP } }, expect.any(String));
  });

  it('skips a run that comes due while the last one is still running, and runs again after it ends', async () => {
    let finishFirst!: () => void;
    const work = jest.fn<Promise<void>, []>().mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; })).mockResolvedValue(undefined);
    const logger = fakeLogger();
    const sweep = lockedSweep(work, { logger });

    const first = sweep.run();
    await new Promise((resolve) => setImmediate(resolve));
    await sweep.run();

    expect(work).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith({ action: 'lockedSweep.overlap', data: { lockKey: JobLockKey.NIGHTLY_CLEANUP } }, 'Skipped the test sweep because the previous one is still running');
    finishFirst();
    await first;
    await sweep.run();
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run rather than leaving the timer an unhandled rejection, and runs again next time', async () => {
    const work = jest.fn<Promise<void>, []>().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);
    const logger = fakeLogger();
    const sweep = lockedSweep(work, { logger });

    await expect(sweep.run()).resolves.toBeUndefined();
    await sweep.run();

    expect(logger.error).toHaveBeenCalledWith({ action: 'lockedSweep.failed', data: { lockKey: JobLockKey.NIGHTLY_CLEANUP, error: 'db down' } }, 'The test sweep failed');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('logs a thrown non-error as the failure\'s message', async () => {
    const logger = fakeLogger();

    await lockedSweep(jest.fn<Promise<void>, []>().mockRejectedValue('db down'), { logger }).run();

    expect(logger.error).toHaveBeenCalledWith({ action: 'lockedSweep.failed', data: { lockKey: JobLockKey.NIGHTLY_CLEANUP, error: 'db down' } }, expect.any(String));
  });

  it('gives each run its own read memo, so a read the run repeats is made once per run', async () => {
    // Stands in for the root Prisma client, the only one whose reads are remembered.
    const root = asPrismaClient({ $transaction: jest.fn() });
    const load = jest.fn(async () => ({ name: 'NFL' }));
    const read = () => memoizedRead(root, `${ReadMemoKey.sportLeague}nfl`, load);
    const sweep = lockedSweep(async () => { await read(); await read(); });

    await sweep.run();
    expect(load).toHaveBeenCalledTimes(1);
    await sweep.run();

    expect(load).toHaveBeenCalledTimes(2);
  });

  describe('on its timer', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('first runs a full interval after starting, then once per interval, and no more once stopped', async () => {
      const work = jest.fn(async () => undefined);
      const sweep = lockedSweep(work);

      sweep.start();
      await jest.advanceTimersByTimeAsync(INTERVAL_MS - 1);
      expect(work).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(work).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(work).toHaveBeenCalledTimes(2);
      sweep.stop();
      await jest.advanceTimersByTimeAsync(10 * INTERVAL_MS);

      expect(work).toHaveBeenCalledTimes(2);
    });

    it('first runs after the given delay when staggered, then once per interval from there', async () => {
      const work = jest.fn(async () => undefined);
      const sweep = lockedSweep(work, { firstRunAfterMs: INTERVAL_MS + 15_000 });

      sweep.start();
      await jest.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(work).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(15_000);
      expect(work).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(work).toHaveBeenCalledTimes(2);
      sweep.stop();
    });

    it('never runs when stopped before its first run comes', async () => {
      const work = jest.fn(async () => undefined);
      const sweep = lockedSweep(work);

      sweep.start();
      sweep.stop();
      await jest.advanceTimersByTimeAsync(10 * INTERVAL_MS);

      expect(work).not.toHaveBeenCalled();
    });

    it('still runs once per interval when started twice', async () => {
      const work = jest.fn(async () => undefined);
      const sweep = lockedSweep(work);

      sweep.start();
      sweep.start();
      await jest.advanceTimersByTimeAsync(2 * INTERVAL_MS);

      expect(work).toHaveBeenCalledTimes(2);
      sweep.stop();
    });

    it('can be stopped before it was started, and then starts as usual', async () => {
      const work = jest.fn(async () => undefined);
      const sweep = lockedSweep(work);

      sweep.stop();
      sweep.start();
      await jest.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(work).toHaveBeenCalledTimes(1);
      sweep.stop();
    });

    describe('with an interval read after each run', () => {
      it('first runs after the given delay, then waits the interval it reads after each run, so a changed setting applies from the next run', async () => {
        const work = jest.fn(async () => undefined);
        let intervalMs = 30 * INTERVAL_MS;
        const sweep = lockedSweep(work, { intervalMs: () => Promise.resolve(intervalMs), firstRunAfterMs: INTERVAL_MS });

        sweep.start();
        await jest.advanceTimersByTimeAsync(INTERVAL_MS);
        expect(work).toHaveBeenCalledTimes(1);
        intervalMs = 5 * INTERVAL_MS;
        await jest.advanceTimersByTimeAsync(30 * INTERVAL_MS - 1);
        expect(work).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(work).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(5 * INTERVAL_MS);
        expect(work).toHaveBeenCalledTimes(3);
        sweep.stop();
        await jest.advanceTimersByTimeAsync(100 * INTERVAL_MS);

        expect(work).toHaveBeenCalledTimes(3);
      });

      it('first runs a minute after starting when no first delay is given', async () => {
        const work = jest.fn(async () => undefined);
        const sweep = lockedSweep(work, { intervalMs: () => Promise.resolve(60 * INTERVAL_MS) });

        sweep.start();
        await jest.advanceTimersByTimeAsync(60_000);

        expect(work).toHaveBeenCalledTimes(1);
        sweep.stop();
      });

      it('logs an interval it cannot read and tries again a minute later, rather than stopping', async () => {
        const work = jest.fn(async () => undefined);
        const logger = fakeLogger();
        const readInterval = jest.fn<Promise<number>, []>().mockRejectedValueOnce(new Error('settings unreadable')).mockResolvedValue(60 * INTERVAL_MS);
        const sweep = lockedSweep(work, { intervalMs: readInterval, firstRunAfterMs: INTERVAL_MS, logger });

        sweep.start();
        await jest.advanceTimersByTimeAsync(INTERVAL_MS);
        await jest.advanceTimersByTimeAsync(60_000);

        expect(work).toHaveBeenCalledTimes(2);
        expect(logger.error).toHaveBeenCalledWith(
          { action: 'lockedSweep.intervalReadFailed', data: { lockKey: JobLockKey.NIGHTLY_CLEANUP, error: 'settings unreadable' } },
          expect.any(String),
        );
        sweep.stop();
      });

      it('schedules nothing more when stopped while a run is under way, and restarts cleanly', async () => {
        let finishRun!: () => void;
        const work = jest.fn<Promise<void>, []>()
          .mockImplementationOnce(() => new Promise<void>((resolve) => { finishRun = resolve; }))
          .mockResolvedValue(undefined);
        const sweep = lockedSweep(work, { intervalMs: () => Promise.resolve(INTERVAL_MS), firstRunAfterMs: INTERVAL_MS });

        sweep.start();
        await jest.advanceTimersByTimeAsync(INTERVAL_MS);
        sweep.stop();
        finishRun();
        await jest.advanceTimersByTimeAsync(10 * INTERVAL_MS);
        expect(work).toHaveBeenCalledTimes(1);

        sweep.start();
        await jest.advanceTimersByTimeAsync(2 * INTERVAL_MS);
        expect(work).toHaveBeenCalledTimes(3);
        sweep.stop();
      });
    });
  });
});
