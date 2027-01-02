/**
 * ContestAutoDrawScheduler — has every contest with an automatic draw drawn at its lock when
 * nobody has drawn it yet (#4560): a squares board its numbers (#1760), a Sweepstakes its deal
 * (#2700). The commissioner may still draw early by hand, and a squares board that fills draws at
 * the claim that fills it; this sweep catches every contest that reaches its lock undrawn.
 *
 * Each sweep asks the contests side which contests are due their draw
 * (`ContestRepository.findDueForDraw`), as their locks stand now, so a moved lock needs no
 * rescheduling. It knows nothing of contest types, and draws none itself: it queues one
 * DRAW_CONTEST job per due contest, in one insert, so contests locking in the same minute draw in
 * parallel on the job runners and a slow or failing one holds up no other. A draw that throws fails
 * its job, and the next sweep queues a fresh one while the contest is still due: the sweep is the
 * retry. A job's dedupe key keeps one waiting job per contest. Every server task runs this
 * scheduler, and the sweep runs on the one holding its job lock (#1159).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ContestRepository, UnitOfWork } from '@poolmaster/shared/db';
import { JobLockKey, type JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import type { ScheduleRunJobs } from '../background-jobs/background-job-queue';
import { drawContestJob } from './draw-contest-job';

export interface ContestAutoDrawSchedulerOptions {
  contests: Pick<ContestRepository, 'findDueForDraw'>;
  jobs: ScheduleRunJobs;
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  /** Keeps the sweep to one server task. */
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
  /** How often the sweep runs. */
  intervalMs: number;
}

export class ContestAutoDrawScheduler {
  private readonly lockedSweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: ContestAutoDrawSchedulerOptions) {
    this.now = options.now;
    this.lockedSweep = options.sweeps({
      lockKey: JobLockKey.CONTEST_AUTO_DRAW,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: options.intervalMs,
      label: 'automatic draw sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  /**
   * Starts this server task's check for contests that reached their lock undrawn. Called at
   * server start.
   */
  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Automatic draw scheduler started');
  }

  /** Ends the check on this server task, for shutdown. */
  stop(): void {
    this.lockedSweep.stop();
  }

  private async sweep(): Promise<void> {
    const contestIds = await this.options.contests.findDueForDraw(this.now());
    if (contestIds.length === 0) return;
    // The automatic draw sweep's timer starts each contest's draw (a sweep holds the job starter, #3152).
    const queuedCount = await this.options.jobs.enqueueAll(contestIds.map((contestId) => drawContestJob(this.options.jobs, contestId)));
    // A contest whose job is still waiting is due again but queues nothing.
    this.options.logger?.info({ action: 'contest.autoDraw.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Automatic draw sweep queued its draws');
  }
}
