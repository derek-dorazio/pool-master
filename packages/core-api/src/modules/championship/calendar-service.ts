/**
 * A league's championship calendar (#2021): its years open and closed, the year it is in now, what
 * still holds each open year open and, once known, the date an open year settles (#2666), so the
 * web names a year from the API and never the clock.
 */

import type { ChampionshipSeasonReader, ClosedYearReader, ContestYearReader, LeagueMembershipRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { type ChampionshipCalendar, type ChampionshipCalendarYear, championshipCalendar, championshipYearSettlesAt, ContestStatus, currentChampionshipYear, type UnfinishedContest } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestViewer } from '../contests/service';
import { managesLeague } from '../leagues/league-manager';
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
  /** Whether the viewer manages the league, which decides if they see its contests in Set up (#117). */
  memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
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
  /**
   * Newest first, every one the year pickers list, whatever the league's plan (#4114). A year with a
   * cup is among them: a cup is made with a contest it counts, in its Season's championship year.
   */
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
   * it settles: for the championship screens and their year pickers. The years are the same for
   * every viewer; a contest in Set up is named among what holds one open only to a viewer who
   * manages the league (#117, #4387).
   * Don't use for: a page that only names the current year (`getCurrentYear`).
   */
  async getCalendar(leagueId: string, viewer: ContestViewer): Promise<ChampionshipCalendarView> {
    const calendar = await this.readCalendar(leagueId, viewer);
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

  private async readCalendar(leagueId: string, viewer: ContestViewer): Promise<ChampionshipCalendar> {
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
      unfinishedContests: await this.contestsShownTo(viewer, leagueId, unfinishedContests),
      closedYears,
      unfinishedSlots,
      currentSeasonYears,
    });
  }

  /** The contests the viewer may see: one in Set up only when they manage its league (`managesLeague`), as the contest reads have it. */
  private async contestsShownTo(viewer: ContestViewer, leagueId: string, contests: UnfinishedContest[]): Promise<UnfinishedContest[]> {
    const membership = viewer.isRootAdmin ? null : await this.deps.memberships.findByLeagueAndUser(leagueId, viewer.userId);
    return managesLeague(viewer, membership) ? contests : contests.filter((contest) => contest.status !== ContestStatus.DRAFT);
  }
}
