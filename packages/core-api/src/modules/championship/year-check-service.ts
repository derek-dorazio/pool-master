/**
 * One championship year's check (#2666, #2922), run as the CHECK_CHAMPIONSHIP_YEAR job the hourly
 * year check (`year-settle-service.ts`) queues for each year not SETTLED past its settle date
 * (`championshipYearSettlesAt`). The job reads the year again when it runs:
 * - not yet due (a slot's end moved later since the check queued it): it does nothing and leaves
 *   no row;
 * - a contest the year counts still not final holds it: one CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST
 *   finding per sport league of those contests, and the next hourly check queues the year again;
 *   the year's other sport leagues have theirs resolved, in one statement;
 * - else the year moves to CLOSING (#4017), in the same unit of work as the jobs below: from its
 *   commit nothing changes the year's Seasons, slots, events or results, so what each league's
 *   close copies is final;
 * - one year-end job (CLOSE_LEAGUE_CHAMPIONSHIP_YEAR) per league with contests in the year
 *   not yet closed, in one insert; each job's dedupe key keeps one waiting per league and year;
 * - else, every league closed, the year is SETTLED.
 * Run again, it writes nothing more: findings already resolved stay so, a raised finding is only
 * seen again, a year end still waiting is not queued twice, and a SETTLED year never moves.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ChampionshipYearRepository, ContestYearReader } from '@poolmaster/shared/db';
import { championshipYearSettlesAt, type BackgroundJobRequest, ProviderSyncFindingKind, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { CheckChampionshipYearJobPayload } from './year-check-job-requests';
import type { SettleSeasons } from './settle-seasons';
import { closeLeagueChampionshipYearJob } from './year-close-job-requests';

export interface ChampionshipYearCheckDeps {
  years: Pick<ChampionshipYearRepository, 'startClosing' | 'settle'>;
  settleSeasons: Pick<SettleSeasons, 'readSettleSeasons'>;
  /** The contests that hold the year, and the leagues still to close it. */
  contestYears: Pick<ContestYearReader, 'findUnfinishedOfYears' | 'findLeaguesToClose'>;
  jobs: JobRequests;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeagues'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What one year's check did. */
const YearCheckOutcome = {
  NOT_DUE: 'NOT_DUE',
  WAITING_ON_CONTESTS: 'WAITING_ON_CONTESTS',
  CLOSING_LEAGUES: 'CLOSING_LEAGUES',
  SETTLED: 'SETTLED',
} as const;
type YearCheckOutcome = (typeof YearCheckOutcome)[keyof typeof YearCheckOutcome];

/** What one year's check did, and how many rows it wrote; or the year end jobs it answers, one per league still to close. */
type YearCheckResult =
  | { outcome: Exclude<YearCheckOutcome, typeof YearCheckOutcome.CLOSING_LEAGUES>; changedCount: number }
  | { outcome: typeof YearCheckOutcome.CLOSING_LEAGUES; changedCount: number; jobs: BackgroundJobRequest[] };

export class ChampionshipYearCheck {
  private readonly now: Clock;

  constructor(private readonly deps: ChampionshipYearCheckDeps) {
    this.now = deps.now;
  }

  /**
   * The CHECK_CHAMPIONSHIP_YEAR job. A check that changed nothing (not yet due, a year end already
   * waiting, or a year settled already) leaves no row (#1865), and nor does one waiting on contests:
   * its finding is the record, and the hourly check would otherwise leave a row an hour per year.
   * @jobRunner CHECK_CHAMPIONSHIP_YEAR
   */
  async checkJobYear({ championshipYear }: CheckChampionshipYearJobPayload): Promise<BackgroundJobAnswer> {
    const check = await this.checkYear(championshipYear);
    const end = (changedCount: number) => (changedCount === 0 || check.outcome === YearCheckOutcome.WAITING_ON_CONTESTS
      ? DISCARD_BACKGROUND_JOB
      : { changedCount, result: { championshipYear, outcome: check.outcome } });
    if (check.outcome !== YearCheckOutcome.CLOSING_LEAGUES) return end(check.changedCount);
    return new QueuesJobs(check.jobs, (queued) => {
      this.deps.logger?.info({ action: 'championship.year.closingLeagues', data: { championshipYear, leagueCount: check.jobs.length, queuedCount: queued } }, 'Queued the year end of each league in a championship year');
      return end(check.changedCount + queued);
    });
  }

  /** Checks one year not SETTLED: not due yet, waiting on contests, closing its leagues, or settled. */
  async checkYear(year: number): Promise<YearCheckResult> {
    const now = this.now();
    const seasons = (await this.deps.settleSeasons.readSettleSeasons([year])).get(year) ?? [];
    const settlesAt = championshipYearSettlesAt(seasons);
    if (settlesAt === null || now.getTime() < settlesAt.getTime()) return { outcome: YearCheckOutcome.NOT_DUE, changedCount: 0 };
    const unfinished = await this.deps.contestYears.findUnfinishedOfYears([year], now);
    // A contest's championship year is its Season's, so its Season is one of the year's.
    const heldSeasonIds = new Set(unfinished.map((contest) => contest.sportLeagueSeasonId));
    const holding = new Set(seasons.filter((season) => heldSeasonIds.has(season.sportLeagueSeasonId)).map((season) => season.sportLeagueId));
    // A sport league whose contests are all final no longer holds the year, whatever another's do.
    const released = [...new Set(seasons.map((season) => season.sportLeagueId))].filter((sportLeagueId) => !holding.has(sportLeagueId));
    await this.deps.findings.resolveOfLeagues({ kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, sportLeagueIds: released });
    if (unfinished.length > 0) {
      await this.deps.findings.raise([...holding].map((sportLeagueId) => ({
        kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId,
        sportEventId: null,
        providerId: null,
        providerValue: null,
        providerValueName: null,
      })));
      this.deps.logger?.warn(
        { action: 'championship.year.waitingOnContests', data: { championshipYear: year, settlesAt, contestIds: unfinished.map((contest) => contest.id) } },
        'A championship year is past its settle date and contests it counts are not final',
      );
      return { outcome: YearCheckOutcome.WAITING_ON_CONTESTS, changedCount: holding.size };
    }
    // The year stops taking changes with the write that queues its leagues' year ends (#4017).
    const closing = await this.deps.years.startClosing(year);
    if (closing) {
      this.deps.logger?.info({ action: 'championship.year.closing', data: { championshipYear: year } }, 'A championship year began to close: nothing changes its events or results from here on');
    }
    const leagueIds = await this.deps.contestYears.findLeaguesToClose(year);
    if (leagueIds.length > 0) {
      // One year end per league still to close in the due year.
      return { outcome: YearCheckOutcome.CLOSING_LEAGUES, changedCount: closing ? 1 : 0, jobs: leagueIds.map((leagueId) => closeLeagueChampionshipYearJob(this.deps.jobs, { leagueId, championshipYear: year })) };
    }
    const settled = await this.deps.years.settle(year, now);
    if (settled) {
      this.deps.logger?.info({ action: 'championship.year.settled', data: { championshipYear: year, settledAt: now } }, 'Settled a championship year');
    }
    return { outcome: YearCheckOutcome.SETTLED, changedCount: settled ? 1 : 0 };
  }
}
