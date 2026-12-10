/**
 * SweepstakesAutoDrawScheduler — deals a Sweepstakes its draw five minutes before its cutoff when
 * nobody has drawn it yet (#2700), as `SquaresAutoDrawScheduler` draws a squares board's numbers.
 * The commissioner may still draw early by hand; this sweep catches every Sweepstakes that
 * reaches its cutoff undrawn, so none goes live with nobody dealt a pick.
 *
 * Each sweep reads the open, undrawn Sweepstakes with an entry whose covered slot starts within the
 * lead time (its own start, never its event's, #2694), as the slot stands now, so a moved start
 * needs no rescheduling. It draws none itself: it queues one DRAW_SWEEPSTAKES job per due contest,
 * in one insert, and each job draws through `SelectionService.drawWhenDue`, the draw a
 * commissioner's `runDraw` makes. A draw that throws fails its job, and the next sweep queues a
 * fresh one while the contest is still due: the sweep is the retry. A job's dedupe key keeps one
 * waiting job per contest. Every server task runs this scheduler, and the sweep runs on the one
 * holding its job lock (#1159).
 */

import type { FastifyBaseLogger } from 'fastify';
import { SeasonSlotStatus, SportEventStatus } from '@poolmaster/shared/domain';
import type { ContestRepository, UnitOfWork } from '@poolmaster/shared/db';
import type { JobLock } from '../../core/job-lock';
import { LockedSweep } from '../../core/locked-sweep';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { AUTO_DRAW_LEAD_MS } from './auto-draw';
import { drawSweepstakesJob } from './sweepstakes-draw-job';

/** Every minute, so a Sweepstakes draws within a minute of its moment, five minutes before its cutoff. */
const SWEEP_INTERVAL_MS = 60 * 1000;
/** Off the minute the other sweeps start on, so they don't all reach the database together. */
const FIRST_SWEEP_AFTER_MS = 43 * 1000;
const SWEEP_LOCK_KEY = 'sweepstakes-auto-draw';
/** A covered slot still to start: a started one has closed the contest's picks, so its draw is refused. */
const SLOT_STILL_TO_START = [SeasonSlotStatus.SCHEDULED] as const;
/** A test slot's event still to start, for the same reason. */
const EVENT_STILL_TO_START = [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED] as const;

export interface SweepstakesAutoDrawSchedulerOptions {
  contests: Pick<ContestRepository, 'findSweepstakesDueForDraw'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  /** Keeps the sweep to one server task. */
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now?: () => Date;
}

export class SweepstakesAutoDrawScheduler {
  private readonly lockedSweep: LockedSweep;
  private readonly now: () => Date;

  constructor(private readonly options: SweepstakesAutoDrawSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
    this.lockedSweep = new LockedSweep({
      lockKey: SWEEP_LOCK_KEY,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: SWEEP_INTERVAL_MS,
      firstRunAfterMs: FIRST_SWEEP_AFTER_MS,
      label: 'Sweepstakes automatic draw sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Sweepstakes automatic draw scheduler started');
  }

  stop(): void {
    this.lockedSweep.stop();
  }

  /** One sweep, when this task holds the lock and no sweep is still running here. Exposed so tests need not wait on the timer. */
  runSweep(): Promise<void> {
    return this.lockedSweep.run();
  }

  private async sweep(): Promise<void> {
    const now = this.now();
    const contestIds = await this.options.contests.findSweepstakesDueForDraw({
      startsBy: new Date(now.getTime() + AUTO_DRAW_LEAD_MS),
      slotStatuses: SLOT_STILL_TO_START,
      eventStatuses: EVENT_STILL_TO_START,
    });
    if (contestIds.length === 0) return;
    // poolmaster-allow-direct-job: the Sweepstakes automatic draw sweep's timer starts each contest's draw
    const queuedCount = await this.options.jobs.enqueueAll(contestIds.map((contestId) => drawSweepstakesJob(this.options.jobs, contestId)));
    // A contest whose job is still waiting is due again but queues nothing.
    this.options.logger?.info({ action: 'sweepstakes.autoDraw.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Sweepstakes automatic draw sweep queued its draws');
  }
}
