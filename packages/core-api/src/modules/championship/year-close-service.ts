/**
 * The year-end job (#2021, #2666): closes one league's championship year, once. The hourly year
 * check (`year-settle-service.ts`) queues it only after the year's settle date, with every contest
 * the year counts final. The job checks again as it runs: every counted contest final and every
 * cup of the year crowned (#2036). The close freezes the league's profiles (#2035) and writes each
 * squad's final place (LeagueChampionshipYearStanding) in one write, so a closed year's standings
 * are read, never worked out again. Never reopened.
 */

import type { LeagueChampionshipYearKey, LeagueChampionshipYearRepository } from '@poolmaster/shared/db';
import type { FastifyBaseLogger } from 'fastify';
import type { CloseLeagueChampionshipYearJobPayload } from './year-close-job-requests';
import type { ChampionshipService } from './service';

export interface ChampionshipYearCloseServiceDeps {
  years: Pick<LeagueChampionshipYearRepository, 'isClosed' | 'readYearState' | 'close'>;
  /** The year's standings as they stand at the close: the one computation, under the league's profiles the close freezes. */
  standings: Pick<ChampionshipService, 'getYear'>;
  now?: () => Date;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info'>;
}

/** How many years a run closed, as a job answers. */
export interface YearCloseResult {
  changedCount: number;
}

/** The one writer of a league's closed championship years; closes a year once, when it is over. */
export class ChampionshipYearCloseService {
  private readonly now: () => Date;

  constructor(private readonly deps: ChampionshipYearCloseServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job. */
  async closeJobYear(payload: CloseLeagueChampionshipYearJobPayload): Promise<YearCloseResult> {
    return { changedCount: await this.closeYear(payload) ? 1 : 0 };
  }

  /** Closes one league's year when nothing holds it open; false when it stays open or was closed already. */
  async closeYear(key: LeagueChampionshipYearKey): Promise<boolean> {
    if (await this.deps.years.isClosed(key)) return false;
    const now = this.now();
    const state = await this.deps.years.readYearState(key, now);
    if (state.contestCount === 0 || state.unfinishedContestCount > 0 || state.uncrownedCupCount > 0) {
      this.deps.logger?.debug({ action: 'championship.year.open', data: { ...key, ...state } }, 'Championship year still open');
      return false;
    }
    const year = await this.deps.standings.getYear(key.leagueId, key.championshipYear);
    const standings = year.standings.map((row) => ({ squadId: row.squad.id, position: row.position, displayPosition: row.displayPosition, points: row.points }));
    const closed = await this.deps.years.close(key, now, standings);
    if (closed) this.deps.logger?.info({ action: 'championship.year.closed', data: { ...key, closedAt: now, squadCount: standings.length } }, 'Closed a championship year');
    return closed;
  }
}
