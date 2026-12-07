/**
 * The hourly championship year check (#2666): settles each OPEN championship year once it is past
 * its settle date (`championshipYearSettlesAt`: its latest real slot end plus that slot's provider
 * league's stat correction window, never stored).
 *
 * Each run reads the OPEN years. For each one past its settle date:
 * - a contest the year counts still not final holds it: one CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST
 *   finding per sport league of those contests (the log names them), and the next run looks again;
 *   a sport league with none unfinished has its finding resolved;
 * - else one year-end job (CLOSE_LEAGUE_CHAMPIONSHIP_YEAR) per league with contests in the year
 *   not yet closed, in one insert; each job's dedupe key keeps one waiting per league and year;
 * - else, every league closed, the year is SETTLED.
 * Each run also queues the year-end job of any league year closed before the close stored its
 * standings, which stores them under the year's frozen profiles; once stored, it finds none.
 * Hourly, not daily: a restart starts the timer over, and a run past nothing due costs a read of
 * the OPEN years. Every server task runs it; the run is on the task holding its job lock (#1159).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ChampionshipYearRepository } from '@poolmaster/shared/db';
import { championshipYearSettlesAt, ProviderSyncFindingKind, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import type { JobLock } from '../../core/job-lock';
import { LockedSweep } from '../../core/locked-sweep';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { closeLeagueChampionshipYearJob } from './year-close-job-requests';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Off the minute the other sweeps start on, so they don't all reach the database together. */
const FIRST_CHECK_AFTER_MS = 71 * 1000;
const CHECK_LOCK_KEY = 'championship-year-settle';

export interface ChampionshipYearSettleSchedulerOptions {
  years: ChampionshipYearRepository;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeague'>;
  /** Keeps the check to one server task. */
  jobLock: JobLock;
  logger?: FastifyBaseLogger;
  now?: () => Date;
}

/** One championship year's Seasons, as the repository groups them for the settle date. */
type ChampionshipYearSeasons = Awaited<ReturnType<ChampionshipYearRepository['readSettleSeasons']>> extends Map<number, infer T> ? T : never;

/** What one year's check did. */
const YearCheckOutcome = {
  NOT_DUE: 'NOT_DUE',
  WAITING_ON_CONTESTS: 'WAITING_ON_CONTESTS',
  CLOSING_LEAGUES: 'CLOSING_LEAGUES',
  SETTLED: 'SETTLED',
} as const;
type YearCheckOutcome = (typeof YearCheckOutcome)[keyof typeof YearCheckOutcome];

export class ChampionshipYearSettleScheduler {
  private readonly lockedSweep: LockedSweep;
  private readonly now: () => Date;

  constructor(private readonly options: ChampionshipYearSettleSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
    this.lockedSweep = new LockedSweep({
      lockKey: CHECK_LOCK_KEY,
      jobLock: options.jobLock,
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

  /** Checks every OPEN year, oldest first, and answers what each check did. */
  async checkYears(): Promise<Map<number, YearCheckOutcome>> {
    const outcomes = new Map<number, YearCheckOutcome>();
    await this.queueMissingStandings();
    const open = await this.options.years.findOpenYears();
    // The Seasons of every open year in one read; a year past its settle date then reads its own.
    const seasonsByYear = await this.options.years.readSettleSeasons(open);
    for (const year of open) {
      outcomes.set(year, await this.checkYear(year, seasonsByYear.get(year)));
    }
    this.options.logger?.info({ action: 'championship.yearCheck.ran', data: { outcomes: Object.fromEntries(outcomes) } }, 'Championship year check finished');
    return outcomes;
  }

  /** Queues the year-end job of each league year closed with no standings stored, which stores them. */
  private async queueMissingStandings(): Promise<void> {
    const keys = await this.options.years.findClosedYearsWithoutStandings();
    if (keys.length === 0) return;
    // poolmaster-allow-direct-job: the championship year check's timer stores closed years' missing standings
    await this.options.jobs.enqueueAll(keys.map((key) => closeLeagueChampionshipYearJob(this.options.jobs, key)));
    this.options.logger?.info({ action: 'championship.year.storingStandings', data: { leagueYearCount: keys.length } }, 'Queued the year end of each closed league year with no standings stored');
  }

  /**
   * Checks one OPEN year: not due yet, waiting on contests, closing its leagues, or settled. The
   * year's Seasons come from the run that reads every open year's at once, or are read here.
   */
  async checkYear(year: number, readSeasons?: ChampionshipYearSeasons): Promise<YearCheckOutcome> {
    const now = this.now();
    const seasons = readSeasons ?? (await this.options.years.readSettleSeasons([year])).get(year) ?? [];
    const settlesAt = championshipYearSettlesAt(seasons);
    if (settlesAt === null || now.getTime() < settlesAt.getTime()) return YearCheckOutcome.NOT_DUE;
    const unfinished = await this.options.years.findUnfinishedContests([year], now);
    const holding = new Set(unfinished.map((contest) => contest.sportLeagueId));
    // A sport league whose contests are all final no longer holds the year, whatever another's do.
    for (const sportLeagueId of new Set(seasons.map((season) => season.sportLeagueId))) {
      if (holding.has(sportLeagueId)) continue;
      await this.options.findings.resolveOfLeague({ kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, sportLeagueId, exceptParticipantIds: [] });
    }
    if (unfinished.length > 0) {
      await this.options.findings.raise([...holding].map((sportLeagueId) => ({
        kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId,
        sportEventId: null,
        providerId: null,
        providerValue: null,
        providerValueName: null,
      })));
      this.options.logger?.warn(
        { action: 'championship.year.waitingOnContests', data: { championshipYear: year, settlesAt, contestIds: unfinished.map((contest) => contest.id) } },
        'A championship year is past its settle date and contests it counts are not final',
      );
      return YearCheckOutcome.WAITING_ON_CONTESTS;
    }
    const leagueIds = await this.options.years.findLeaguesToClose(year);
    if (leagueIds.length > 0) {
      // poolmaster-allow-direct-job: the championship year check's timer starts each year end
      await this.options.jobs.enqueueAll(leagueIds.map((leagueId) => closeLeagueChampionshipYearJob(this.options.jobs, { leagueId, championshipYear: year })));
      this.options.logger?.info({ action: 'championship.year.closingLeagues', data: { championshipYear: year, leagueCount: leagueIds.length } }, 'Queued the year end of each league in a championship year');
      return YearCheckOutcome.CLOSING_LEAGUES;
    }
    if (await this.options.years.settle(year, now)) {
      this.options.logger?.info({ action: 'championship.year.settled', data: { championshipYear: year, settledAt: now } }, 'Settled a championship year');
    }
    return YearCheckOutcome.SETTLED;
  }
}
