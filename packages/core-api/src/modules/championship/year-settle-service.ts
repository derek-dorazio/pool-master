/**
 * The hourly championship year check (#2666, #2922): finds each championship year not SETTLED past its
 * settle date (`championshipYearSettlesAt`: its latest real slot end plus that slot's provider
 * league's stat correction window, never stored) and queues one CHECK_CHAMPIONSHIP_YEAR job per
 * year, in one insert; the job (`year-check-service.ts`) waits on the year's contests, queues its
 * leagues' year ends, or settles it. The dedupe key keeps one job waiting per year.
 *
 * Hourly, not daily: a restart starts the timer over, and a run past nothing due costs a read of
 * the unsettled years and their Seasons. Every server task runs it; the run is on the task holding its
 * job lock (#1159). The check only reads and queues: it writes no finding and settles no year.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ChampionshipYearRepository, UnitOfWork } from '@poolmaster/shared/db';
import { championshipYearSettlesAt } from '@poolmaster/shared/domain';
import type { JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import type { SettleSeasons } from './settle-seasons';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { checkChampionshipYearJob } from './year-check-job-requests';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Off the minute the other sweeps start on, so they don't all reach the database together. */
const FIRST_CHECK_AFTER_MS = 71 * 1000;
const CHECK_LOCK_KEY = 'championship-year-settle';

export interface ChampionshipYearSettleSchedulerOptions {
  years: Pick<ChampionshipYearRepository, 'findUnsettledYears'>;
  settleSeasons: Pick<SettleSeasons, 'readSettleSeasons'>;
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  /** Keeps the check to one server task. */
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
}

export class ChampionshipYearSettleScheduler {
  private readonly lockedSweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: ChampionshipYearSettleSchedulerOptions) {
    this.now = options.now;
    this.lockedSweep = options.sweeps({
      lockKey: CHECK_LOCK_KEY,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: CHECK_INTERVAL_MS,
      firstRunAfterMs: FIRST_CHECK_AFTER_MS,
      label: 'championship year check',
      logger: options.logger,
    }, async () => {
      await this.checkYears();
    });
  }

  /**
   * Starts this server task's hourly check for championship years past their settle date. Called at
   * server start.
   */
  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Championship year check started');
  }

  /** Ends the hourly check on this server task, for shutdown. */
  stop(): void {
    this.lockedSweep.stop();
  }


  /** Queues a check of every year, OPEN or CLOSING, past its settle date, and answers those years, oldest first. */
  async checkYears(): Promise<number[]> {
    const now = this.now();
    const unsettled = await this.options.years.findUnsettledYears();
    // The Seasons of every such year in one read.
    const seasonsByYear = await this.options.settleSeasons.readSettleSeasons(unsettled);
    const due = unsettled.filter((year) => {
      const settlesAt = championshipYearSettlesAt(seasonsByYear.get(year) ?? []);
      return settlesAt !== null && now.getTime() >= settlesAt.getTime();
    });
    // The championship year check's timer queues the check of each year past its settle date (a sweep holds the job starter, #3152).
    const queued = await this.options.jobs.enqueueAll(due.map((year) => checkChampionshipYearJob(this.options.jobs, year)));
    this.options.logger?.info({ action: 'championship.yearCheck.ran', data: { unsettledYears: unsettled, dueYears: due, queuedCount: queued } }, 'Championship year check finished');
    return due;
  }
}
