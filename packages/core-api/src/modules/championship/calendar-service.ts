/**
 * A league's championship calendar (#2021): its years open and closed, the year it is in now, what
 * still holds each open year open and, once known, the date an open year settles (#2666), so the
 * web names a year from the API and never the clock.
 */

import type { ChampionshipSeasonReader, ClosedYearReader, ContestYearReader, CrownedCupReader, CupContestReader, CupRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { type ChampionshipCalendar, type ChampionshipCalendarYear, championshipCalendar, championshipYearSettlesAt, ContestStatus, currentChampionshipYear, PlanFeature } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { SettleSeasons } from './settle-seasons';

export interface ChampionshipCalendarServiceDeps {
  /** The years the league has closed. */
  closedYears: Pick<ClosedYearReader, 'findYearNumbers'>;
  /** The years its contests are in, and what they hold open. */
  contestYears: Pick<ContestYearReader, 'findOpenYearSeasons' | 'findUnfinished' | 'findOpenYearStatuses'>;
  /** The slots that hold an open year, and the sport leagues' current years. */
  seasons: Pick<ChampionshipSeasonReader, 'findLastUnfinishedSlots' | 'findCurrentYears'>;
  /** Each open year's Seasons and slots, for its settle date (`championshipYearSettlesAt`). */
  settleSeasons: Pick<SettleSeasons, 'readSettleSeasons'>;
  /** The seasons the league has an open cup in, which the year picker offers beside the calendar's years (#3135). */
  cups: Pick<CupRepository, 'findOpenByLeague'>;
  cupContests: Pick<CupContestReader, 'findListedYears'>;
  /** The seasons it has a crowned cup in, offered the same way. */
  crownedCups: Pick<CrownedCupReader, 'findYears'>;
  /** The league's plan: without PAST_YEARS the picker offers only open years (#948); without CUP_STANDINGS no cup-only season. */
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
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
  /**
   * The years Championships and a team's history offer in their year picker (#3135), newest
   * first: on a plan with PAST_YEARS every calendar year and, with CUP_STANDINGS, every season the
   * league has a cup in; without PAST_YEARS only the open years.
   */
  offeredYears: number[];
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

  /**
   * The championship year the league is in now, the same one its calendar names; null when there is
   * none: League home and the championship's settings.
   * Don't use for: the league's other years, or whether a year is closed (`getCalendar`).
   */
  async getCurrentYear(leagueId: string): Promise<number | null> {
    // The closed years first, as `readCalendar` reads them.
    const closedYears = await this.deps.closedYears.findYearNumbers(leagueId);
    const [open, currentSeasonYears] = await Promise.all([
      this.deps.contestYears.findOpenYearStatuses(leagueId, closedYears, this.now()),
      this.deps.seasons.findCurrentYears(),
    ]);
    const currentYear = currentChampionshipYear({
      openContestYears: [...new Set(open.map((row) => row.championshipYear))],
      liveContestYears: open.filter((row) => row.status === ContestStatus.ACTIVE).map((row) => row.championshipYear),
      closedYears,
      currentSeasonYears,
    });
    this.deps.logger?.debug({ action: 'championship.currentYear', data: { leagueId, currentYear } }, 'Read a league\'s current championship year');
    return currentYear;
  }

  /**
   * Which championship years a league has, which is current, what holds each open one open and when
   * it settles, and the years its year picker offers under its plan: for the championship screens.
   * Don't use for: a page that only names the current year (`getCurrentYear`).
   */
  async getCalendar(leagueId: string): Promise<ChampionshipCalendarView> {
    const [calendar, entitlements] = await Promise.all([this.readCalendar(leagueId), this.deps.planEntitlements.forLeague(leagueId)]);
    const hasPastYears = entitlements.features.has(PlanFeature.PAST_YEARS);
    const cupYears = hasPastYears && entitlements.features.has(PlanFeature.CUP_STANDINGS)
      ? (await Promise.all([this.readYearsWithOpenCups(leagueId), this.deps.crownedCups.findYears(leagueId)])).flat()
      : [];
    // One read for every open year's Seasons; a closed year has settled and needs none.
    const seasonsByYear = await this.deps.settleSeasons.readSettleSeasons(
      calendar.years.filter((year) => !year.isClosed).map((year) => year.championshipYear),
    );
    const years = calendar.years.map((year) => ({
      ...year,
      settlesAt: championshipYearSettlesAt(seasonsByYear.get(year.championshipYear) ?? []),
    }));
    this.deps.logger?.debug({ action: 'championship.calendar', data: { leagueId, currentYear: calendar.currentYear, yearCount: years.length } }, 'Read a championship calendar');
    const calendarYears = (hasPastYears ? calendar.years : calendar.years.filter((year) => !year.isClosed)).map((year) => year.championshipYear);
    const offeredYears = [...new Set([...calendarYears, ...cupYears])].sort((left, right) => right - left);
    return { currentYear: calendar.currentYear, years, offeredYears };
  }

  private async readCalendar(leagueId: string): Promise<ChampionshipCalendar> {
    const now = this.now();
    // The closed years first: a year that closes after this read is still an open one below.
    const closedYears = await this.deps.closedYears.findYearNumbers(leagueId);
    const [seasons, unfinishedContests, currentSeasonYears] = await Promise.all([
      this.deps.contestYears.findOpenYearSeasons(leagueId, closedYears, now),
      this.deps.contestYears.findUnfinished(leagueId, closedYears, now),
      this.deps.seasons.findCurrentYears(),
    ]);
    const unfinishedSlots = await this.deps.seasons.findLastUnfinishedSlots({ leagueId, sportLeagueSeasonIds: seasons.map((row) => row.sportLeagueSeasonId), closedYears }, now);
    return championshipCalendar({
      openContestYears: [...new Set(seasons.map((row) => row.championshipYear))],
      unfinishedContests,
      closedYears,
      unfinishedSlots,
      currentSeasonYears,
    });
  }

  /** The years with an open cup to show: a cup is made with a contest it counts (#2036), so the years of the open cups' Seasons with a listed contest. */
  private async readYearsWithOpenCups(leagueId: string): Promise<number[]> {
    const cups = await this.deps.cups.findOpenByLeague(leagueId);
    return this.deps.cupContests.findListedYears(leagueId, [...new Set(cups.map((cup) => cup.sportLeagueSeasonId))]);
  }
}
