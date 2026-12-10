/**
 * The hourly championship year check (#2666, #2922): finds each OPEN championship year past its
 * settle date (`championshipYearSettlesAt`: its latest real slot end plus that slot's provider
 * league's stat correction window, never stored) and queues one CHECK_CHAMPIONSHIP_YEAR job per
 * year, in one insert; the job (`year-check-service.ts`) waits on the year's contests, queues its
 * leagues' year ends, or settles it. The dedupe key keeps one job waiting per year.
 *
 * Each run also queues the year-end job of any league year closed before the close stored its
 * standings, which stores them under the year's frozen profiles; once stored, it finds none.
 * Hourly, not daily: a restart starts the timer over, and a run past nothing due costs a read of
 * the OPEN years and their Seasons. Every server task runs it; the run is on the task holding its
 * job lock (#1159). The check only reads and queues: it writes no finding and settles no year.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ChampionshipYearRepository, UnitOfWork } from '@poolmaster/shared/db';
import { championshipYearSettlesAt } from '@poolmaster/shared/domain';
import type { JobLock } from '../../core/job-lock';
import { LockedSweep } from '../../core/locked-sweep';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { checkChampionshipYearJob } from './year-check-job-requests';
import { closeLeagueChampionshipYearJob } from './year-close-job-requests';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Off the minute the other sweeps start on, so they don't all reach the database together. */
const FIRST_CHECK_AFTER_MS = 71 * 1000;
const CHECK_LOCK_KEY = 'championship-year-settle';

export interface ChampionshipYearSettleSchedulerOptions {
  years: Pick<ChampionshipYearRepository, 'findOpenYears' | 'readSettleSeasons' | 'findClosedYearsWithoutStandings'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  /** Keeps the check to one server task. */
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now?: () => Date;
}

export class ChampionshipYearSettleScheduler {
  private readonly lockedSweep: LockedSweep;
  private readonly now: () => Date;

  constructor(private readonly options: ChampionshipYearSettleSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
    this.lockedSweep = new LockedSweep({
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

  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Championship year check started');
  }

  stop(): void {
    this.lockedSweep.stop();
  }

  /** One run, when this task holds the lock and no run is still going here. Exposed so tests need not wait on the timer. */
  runCheck(): Promise<void> {
    return this.lockedSweep.run();
  }

  /** Queues a check of every OPEN year past its settle date, and answers those years, oldest first. */
  async checkYears(): Promise<number[]> {
    await this.queueMissingStandings();
    const now = this.now();
    const open = await this.options.years.findOpenYears();
    // The Seasons of every open year in one read.
    const seasonsByYear = await this.options.years.readSettleSeasons(open);
    const due = open.filter((year) => {
      const settlesAt = championshipYearSettlesAt(seasonsByYear.get(year) ?? []);
      return settlesAt !== null && now.getTime() >= settlesAt.getTime();
    });
    // poolmaster-allow-direct-job: the championship year check's timer queues the check of each year past its settle date
    const queued = await this.options.jobs.enqueueAll(due.map((year) => checkChampionshipYearJob(this.options.jobs, year)));
    this.options.logger?.info({ action: 'championship.yearCheck.ran', data: { openYears: open, dueYears: due, queuedCount: queued } }, 'Championship year check finished');
    return due;
  }

  /** Queues the year-end job of each league year closed with no standings stored, which stores them. */
  private async queueMissingStandings(): Promise<void> {
    const keys = await this.options.years.findClosedYearsWithoutStandings();
    if (keys.length === 0) return;
    // poolmaster-allow-direct-job: the championship year check's timer stores closed years' missing standings
    await this.options.jobs.enqueueAll(keys.map((key) => closeLeagueChampionshipYearJob(this.options.jobs, key)));
    this.options.logger?.info({ action: 'championship.year.storingStandings', data: { leagueYearCount: keys.length } }, 'Queued the year end of each closed league year with no standings stored');
  }
}
