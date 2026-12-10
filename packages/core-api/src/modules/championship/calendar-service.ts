/**
 * A league's championship calendar (#2021): its years open and closed, the year it is in now, what
 * still holds each open year open and, once known, the date an open year settles (#2666), so the
 * web names a year from the API and never the clock.
 */

import type { ChampionshipYearRepository, LeagueChampionshipYearRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { type ChampionshipCalendarYear, championshipCalendar, championshipYearSettlesAt } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';

export interface ChampionshipCalendarServiceDeps {
  years: Pick<LeagueChampionshipYearRepository, 'readCalendarInput'>;
  /** Each open year's Seasons and slots, for its settle date (`championshipYearSettlesAt`). */
  settleSeasons: Pick<ChampionshipYearRepository, 'readSettleSeasons'>;
  /** Only decides which drafts can never open, as the year close does. */
  now: Clock;
  logger?: Pick<FastifyBaseLogger, 'debug'>;
}

/** One year of the calendar with its settle date. */
export interface ChampionshipCalendarYearView extends ChampionshipCalendarYear {
  /**
   * When the year settles (`championshipYearSettlesAt`): its last real slot's end plus that slot's
   * provider league's stat correction window. Null once the league closed it, and while a real
   * slot of the year has no end date yet.
   */
  settlesAt: Date | null;
}

export interface ChampionshipCalendarView {
  currentYear: number | null;
  years: ChampionshipCalendarYearView[];
}

/**
 * Serves a league's championship calendar (`championshipCalendar`); screens name a year from it,
 * never from the clock.
 */
export class ChampionshipCalendarService {
  private readonly now: Clock;

  constructor(private readonly deps: ChampionshipCalendarServiceDeps) {
    this.now = deps.now;
  }

  async getCalendar(leagueId: string): Promise<ChampionshipCalendarView> {
    const calendar = championshipCalendar(await this.deps.years.readCalendarInput(leagueId, this.now()));
    // One read for every open year's Seasons; a closed year has settled and needs none.
    const seasonsByYear = await this.deps.settleSeasons.readSettleSeasons(
      calendar.years.filter((year) => !year.isClosed).map((year) => year.championshipYear),
    );
    const years = calendar.years.map((year) => ({
      ...year,
      settlesAt: championshipYearSettlesAt(seasonsByYear.get(year.championshipYear) ?? []),
    }));
    this.deps.logger?.debug({ action: 'championship.calendar', data: { leagueId, currentYear: calendar.currentYear, yearCount: years.length } }, 'Read a championship calendar');
    return { currentYear: calendar.currentYear, years };
  }
}
