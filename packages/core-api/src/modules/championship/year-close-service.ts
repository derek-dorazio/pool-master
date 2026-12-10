/**
 * The year-end job (#2021, #2666): closes one league's championship year, once. The hourly year
 * check (`year-settle-service.ts`) queues it only after the year's settle date, with every contest
 * the year counts final. The job checks again as it runs: every counted contest final and every
 * cup of the year crowned (#2036). The close freezes the league's profiles (#2035) and writes each
 * squad's final place (LeagueChampionshipYearStanding) in one write, so a closed year's standings
 * are read, never worked out again, and says the year closed (LEAGUE_CHAMPIONSHIP_YEAR_CLOSED), whose
 * follow-up, the year in review, lands in the same write. Never reopened. A year closed before the
 * close stored its standings has them stored by this job too, queued by the hourly check; that is
 * not a close, so it sends no year in review.
 */

import type { LeagueChampionshipYearKey, LeagueChampionshipYearRepository, LeagueChampionshipYearStandingRow } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { CloseLeagueChampionshipYearJobPayload } from './year-close-job-requests';
import type { ChampionshipService } from './service';

export interface ChampionshipYearCloseServiceDeps {
  years: Pick<LeagueChampionshipYearRepository, 'isClosed' | 'readYearState' | 'close' | 'storeMissingStandings'>;
  /** The year's standings as they stand at the close: the one computation, under the league's profiles the close freezes. */
  standings: Pick<ChampionshipService, 'getYear'>;
  /** The close's follow-ups (#2666): the year in review. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info'>;
}

/** How many years a run closed, as a job answers. */
export interface YearCloseResult {
  changedCount: number;
}

/** The one writer of a league's closed championship years; closes a year once, when it is over. */
export class ChampionshipYearCloseService {
  private readonly now: Clock;

  constructor(private readonly deps: ChampionshipYearCloseServiceDeps) {
    this.now = deps.now;
  }

  /** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job. */
  async closeJobYear(payload: CloseLeagueChampionshipYearJobPayload): Promise<YearCloseResult> {
    return { changedCount: await this.closeYear(payload) ? 1 : 0 };
  }

  /**
   * Closes one league's year when nothing holds it open; false when it stays open. A year closed
   * already stays closed: one closed before the close stored its standings has them stored now,
   * under the profiles its close froze (#2035), and true answers that it changed.
   */
  async closeYear(key: LeagueChampionshipYearKey): Promise<boolean> {
    if (await this.deps.years.isClosed(key)) return this.storeMissingStandings(key);
    const now = this.now();
    const state = await this.deps.years.readYearState(key, now);
    if (state.contestCount === 0 || state.unfinishedContestCount > 0 || state.uncrownedCupCount > 0) {
      this.deps.logger?.debug({ action: 'championship.year.open', data: { ...key, ...state } }, 'Championship year still open');
      return false;
    }
    const standings = await this.standingsOf(key);
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED, ...key });
    const closed = await this.deps.years.close(key, now, standings, followUps.jobs);
    if (closed) followUps.queued();
    if (closed) this.deps.logger?.info({ action: 'championship.year.closed', data: { ...key, closedAt: now, squadCount: standings.length } }, 'Closed a championship year');
    return closed;
  }

  /** A closed year with no standings stored (closed before #2666 stored them) has them stored now. */
  private async storeMissingStandings(key: LeagueChampionshipYearKey): Promise<boolean> {
    // A closed year without stored places is worked out under its frozen profiles, as its close saw it.
    const stored = await this.deps.years.storeMissingStandings(key, await this.standingsOf(key));
    if (stored) this.deps.logger?.info({ action: 'championship.year.standingsStored', data: key }, 'Stored a closed championship year\'s standings');
    return stored;
  }

  /** The year's standings as the championship ranks them: the one computation, under the year's profiles. */
  private async standingsOf(key: LeagueChampionshipYearKey): Promise<LeagueChampionshipYearStandingRow[]> {
    const year = await this.deps.standings.getYear(key.leagueId, key.championshipYear);
    return year.standings.map((row) => ({ squadId: row.squad.id, position: row.position, displayPosition: row.displayPosition, points: row.points }));
  }
}
