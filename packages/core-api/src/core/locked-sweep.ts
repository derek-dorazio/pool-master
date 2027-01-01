/**
 * A recurring sweep that runs on one server task (#1159): every task starts the timer, and each
 * tick runs the work only on the task holding the sweep's job lock. A tick that comes due while
 * the last one is still running here is skipped, not overlapped. Each run has a read memo of its
 * own (#1200), as a request has. A failure is logged, never thrown, so the timer carries on and
 * the next tick tries again. Jobs a run queues record SCHEDULE (#1861).
 *
 * The event lifecycle sweep and each kind of clock-driven email run on one of these, each behind a
 * lock of its own (`rules/architecture-rules.md` §4, one recurring job per lock).
 */

import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { UnitOfWork } from '@poolmaster/shared/db';
import { errorMessage } from './error-message';
import { namingUnitsOfWork } from './unit-of-work';
import type { JobLock, JobLockKey } from './job-lock';
import type { JobStarts } from './job-start';
import { runWithReadMemo } from './request-read-memo';

export interface LockedSweepOptions {
  /** The job lock that keeps the sweep to one server task; it also names the sweep in the logs. */
  lockKey: JobLockKey;
  jobLock: JobLock;
  /** Each run is one unit of work (#3005): what it writes commits together, or not at all. */
  unitOfWork: UnitOfWork;
  /**
   * How often the sweep runs once started: a fixed interval, or a read of it made after each run,
   * so a setting an admin changes takes effect from the next run without a restart (#1871). A read
   * that fails waits the factory's `recheckMs` and tries again.
   */
  intervalMs: number | (() => Promise<number>);
  /** Names the sweep in its log lines, such as "event lifecycle sweep". */
  label: string;
  logger?: FastifyBaseLogger;
}

/** A started sweep as its scheduler holds it. */
export interface Sweep {
  start(): void;
  stop(): void;
  /** One run, when this task holds the lock and its last run here has ended. */
  run(): Promise<void>;
}

/**
 * Makes a scheduler's sweep (#3081). Every scheduler takes one, so the app wires `lockedSweeps`
 * and a test keeps the sweep it made to run it, rather than each scheduler exposing a run method
 * of its own for tests.
 */
export type SweepFactory = (options: LockedSweepOptions, work: () => Promise<void>) => Sweep;

/**
 * How long after `start` a sweep first runs: a time within `withinMs` taken from its lock key, so
 * sweeps started together don't all reach the database on the same tick, and each comes at the same
 * time after every start.
 */
export function firstRunAfterMsOf(lockKey: JobLockKey, withinMs: number): number {
  return createHash('sha256').update(lockKey).digest().readUInt32BE(0) % withinMs;
}

/**
 * The app's sweeps, each a `LockedSweep` whose runs open the app's job start scope as SCHEDULE.
 * `recheckMs` is how soon one tries again when the read of its interval fails, and the span the
 * sweeps' first runs are spread over (`firstRunAfterMsOf`).
 */
export function lockedSweeps(starts: Pick<JobStarts, 'runSweep'>, { recheckMs }: { recheckMs: number }): SweepFactory {
  return (options, work) => new LockedSweep(options, work, starts, recheckMs);
}

class LockedSweep implements Sweep {
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  /** Bumped by each start and stop, so a read-interval run that ends after a stop schedules nothing. */
  private generation = 0;

  constructor(
    private readonly options: LockedSweepOptions,
    private readonly work: () => Promise<void>,
    private readonly starts: Pick<JobStarts, 'runSweep'>,
    private readonly recheckMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    const { intervalMs, lockKey } = this.options;
    const firstRunAfterMs = firstRunAfterMsOf(lockKey, this.recheckMs);
    if (typeof intervalMs === 'function') {
      this.generation += 1;
      this.scheduleRead(intervalMs, this.generation, firstRunAfterMs);
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = setInterval(() => {
        void this.run();
      }, intervalMs);
      this.timer.unref();
      void this.run();
    }, firstRunAfterMs);
    this.timer.unref();
  }

  stop(): void {
    this.generation += 1;
    if (this.timer) {
      // One call clears either: the first run's timeout or the interval after it.
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /** One run, when this task holds the lock and its last run here has ended. */
  async run(): Promise<void> {
    const { lockKey, jobLock, unitOfWork, label, logger } = this.options;
    if (this.running) {
      logger?.warn({ action: 'lockedSweep.overlap', data: { lockKey } }, `Skipped the ${label} because the previous one is still running`);
      return;
    }
    this.running = true;
    try {
      const ran = await jobLock.runExclusive(lockKey, () => this.starts.runSweep(() => runWithReadMemo(() => namingUnitsOfWork({ entry: 'sweep', name: label }, () => unitOfWork.run(this.work)))));
      if (!ran) {
        logger?.debug({ action: 'lockedSweep.heldElsewhere', data: { lockKey } }, `Skipped the ${label} because another server task runs it`);
      }
    } catch (error) {
      logger?.error({
        action: 'lockedSweep.failed',
        data: { lockKey, error: errorMessage(error) },
      }, `The ${label} failed`);
    } finally {
      this.running = false;
    }
  }

  /** A read-interval sweep: run after `delayMs`, then read the next interval and schedule again. */
  private scheduleRead(readInterval: () => Promise<number>, generation: number, delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.runThenScheduleRead(readInterval, generation);
    }, delayMs);
    this.timer.unref();
  }

  private async runThenScheduleRead(readInterval: () => Promise<number>, generation: number): Promise<void> {
    await this.run();
    const nextDelayMs = await this.readIntervalMs(readInterval);
    if (generation === this.generation) {
      this.scheduleRead(readInterval, generation, nextDelayMs);
    }
  }

  private async readIntervalMs(readInterval: () => Promise<number>): Promise<number> {
    const { lockKey, label, logger } = this.options;
    try {
      return await readInterval();
    } catch (error) {
      logger?.error({
        action: 'lockedSweep.intervalReadFailed',
        data: { lockKey, error: errorMessage(error) },
      }, `Could not read the ${label}'s interval; trying again shortly`);
      return this.recheckMs;
    }
  }
}
