/**
 * SweepstakesAutoDrawScheduler — deals a Sweepstakes its draw at its lock when nobody has drawn it
 * yet (#2700, #3078), as `SquaresAutoDrawScheduler` draws a squares board's numbers. The
 * commissioner may still draw early by hand; this sweep catches every Sweepstakes that reaches its
 * lock undrawn, so none plays with nobody dealt a pick.
 *
 * Each sweep reads the open or live, undrawn Sweepstakes with an entry whose covered slot's stored
 * lock has passed (never a start, #2694), as the slot stands now, so a moved lock needs no
 * rescheduling. It keeps reading one until it is drawn, however long after its lock (#3107, Derek
 * 12-22: the draw is random, so a late deal favours no one): a draw the worker missed, or one a
 * short field held up (its SWEEPSTAKES_CANNOT_DRAW finding stays open meanwhile), deals once it can.
 * It draws none itself: it queues one DRAW_SWEEPSTAKES job per due contest, in one insert,
 * and each job draws through `SelectionService.drawWhenDue`, the draw a
 * commissioner's `runDraw` makes. A draw that throws fails its job, and the next sweep queues a
 * fresh one while the contest is still due: the sweep is the retry. A job's dedupe key keeps one
 * waiting job per contest. Every server task runs this scheduler, and the sweep runs on the one
 * holding its job lock (#1159).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ContestRepository, UnitOfWork } from '@poolmaster/shared/db';
import type { JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { drawSweepstakesJob } from './sweepstakes-draw-job';

/** Every minute, so a Sweepstakes draws within a minute of its lock. */
const SWEEP_INTERVAL_MS = 60 * 1000;
/** Off the minute the other sweeps start on, so they don't all reach the database together. */
const FIRST_SWEEP_AFTER_MS = 43 * 1000;
const SWEEP_LOCK_KEY = 'sweepstakes-auto-draw';

export interface SweepstakesAutoDrawSchedulerOptions {
  contests: Pick<ContestRepository, 'findSweepstakesDueForDraw'>;
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  /** Keeps the sweep to one server task. */
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
}

export class SweepstakesAutoDrawScheduler {
  private readonly lockedSweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: SweepstakesAutoDrawSchedulerOptions) {
    this.now = options.now;
    this.lockedSweep = options.sweeps({
      lockKey: SWEEP_LOCK_KEY,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: SWEEP_INTERVAL_MS,
      firstRunAfterMs: FIRST_SWEEP_AFTER_MS,
      label: 'Sweepstakes automatic draw sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  /**
   * Starts this server task's check for Sweepstakes that reached their lock undrawn. Called at
   * server start.
   */
  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Sweepstakes automatic draw scheduler started');
  }

  /** Ends the Sweepstakes check on this server task, for shutdown. */
  stop(): void {
    this.lockedSweep.stop();
  }


  private async sweep(): Promise<void> {
    const contestIds = await this.options.contests.findSweepstakesDueForDraw(this.now());
    if (contestIds.length === 0) return;
    // The Sweepstakes automatic draw sweep's timer starts each contest's draw (a sweep holds the job starter, #3152).
    const queuedCount = await this.options.jobs.enqueueAll(contestIds.map((contestId) => drawSweepstakesJob(this.options.jobs, contestId)));
    // A contest whose job is still waiting is due again but queues nothing.
    this.options.logger?.info({ action: 'sweepstakes.autoDraw.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Sweepstakes automatic draw sweep queued its draws');
  }
}
