/**
 * SquaresAutoDrawScheduler — draws a squares board's numbers five minutes before its game kicks
 * off when nobody has drawn them yet (#1760). A board that fills draws at the claim that fills it
 * (`SquaresService.claim`), and the commissioner may still draw early by hand; this sweep catches
 * every board that reaches kickoff undrawn.
 *
 * Each sweep reads the boards whose game kicks off within the lead time, or is under way, as the
 * game stands now, so a moved kickoff needs no rescheduling: the next sweep reads the new time.
 * It draws none itself (#1773): it queues one DRAW_SQUARES_BOARD job per due board, in one insert,
 * so a slate of boards kicking off in the same minute draws in parallel on the job runners, and
 * one slow or failing board holds up no other. Each job draws through `SquaresService.drawWhenDue`,
 * the same path and the same receipts as a manual draw. A draw that throws fails its job, and the
 * next sweep queues a fresh one while the board is still due: the sweep is the retry.
 * A job's dedupe key keeps one waiting job per board, so a sweep that finds a board whose job has
 * not run yet queues nothing more. Every server task runs this scheduler, and the sweep runs on
 * the one holding its job lock (#1159).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ContestSquaresRepository, UnitOfWork } from '@poolmaster/shared/db';
import type { JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { drawSquaresBoardJob } from './squares-draw-job';
import { AUTO_DRAW_LEAD_MS } from './auto-draw';

/** Every minute, so a board draws within a minute of its moment, five minutes before kickoff. */
const SWEEP_INTERVAL_MS = 60 * 1000;
/** Off the minute the other sweeps start on, so they don't all reach the database together. */
const FIRST_SWEEP_AFTER_MS = 37 * 1000;
const SWEEP_LOCK_KEY = 'squares-auto-draw';

export interface SquaresAutoDrawSchedulerOptions {
  squares: Pick<ContestSquaresRepository, 'findDueForAutoDraw'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  /** Keeps the sweep to one server task. */
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
}

export class SquaresAutoDrawScheduler {
  private readonly lockedSweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: SquaresAutoDrawSchedulerOptions) {
    this.now = options.now;
    this.lockedSweep = options.sweeps({
      lockKey: SWEEP_LOCK_KEY,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: SWEEP_INTERVAL_MS,
      firstRunAfterMs: FIRST_SWEEP_AFTER_MS,
      label: 'squares automatic draw sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Squares automatic draw scheduler started');
  }

  stop(): void {
    this.lockedSweep.stop();
  }


  private async sweep(): Promise<void> {
    const now = this.now();
    const contestIds = await this.options.squares.findDueForAutoDraw(now, new Date(now.getTime() + AUTO_DRAW_LEAD_MS));
    if (contestIds.length === 0) return;
    // poolmaster-allow-direct-job: the automatic draw sweep's timer starts each board's draw
    const queuedCount = await this.options.jobs.enqueueAll(contestIds.map((contestId) => drawSquaresBoardJob(this.options.jobs, contestId)));
    // A board whose job is still waiting is due again but queues nothing.
    this.options.logger?.info({ action: 'squares.autoDraw.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Squares automatic draw sweep queued its draws');
  }
}
