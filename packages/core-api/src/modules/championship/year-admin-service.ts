/**
 * The root admin's Championship years page (#2666): every global championship year, its status,
 * when it settles and what it waits on. Read only: the hourly year check settles a year on its own,
 * and nothing here changes one. The settle date is `championshipYearSettlesAt`, the one computation
 * the check reads; the waiting contests are the check's own read of the contests not yet final.
 */

import type { ChampionshipYearRepository, ChampionshipYearUnfinishedContest } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { ChampionshipYearStatus, championshipYearSettlesAt } from '@poolmaster/shared/domain';

/** One championship year as the root admin reads it. */
export interface ChampionshipYearAdminView {
  year: number;
  status: ChampionshipYearStatus;
  /**
   * When it settles: its latest real slot end plus that league's stat correction window. Null while
   * a real slot of it has no end date, and for a year with no Season.
   */
  settlesAt: Date | null;
  settledAt: Date | null;
  /** The counted contests not yet final that hold a year not SETTLED; none for a SETTLED year. */
  waitingOn: ChampionshipYearUnfinishedContest[];
}

export interface ChampionshipYearAdminServiceDeps {
  years: Pick<ChampionshipYearRepository, 'findAll' | 'readSettleSeasons' | 'findUnfinishedContests'>;
  now: Clock;
}

export class ChampionshipYearAdminService {
  private readonly now: Clock;

  constructor(private readonly deps: ChampionshipYearAdminServiceDeps) {
    this.now = deps.now;
  }

  /** Every year, newest first, in three reads however many years there are. */
  async listYears(): Promise<ChampionshipYearAdminView[]> {
    const rows = await this.deps.years.findAll();
    const unsettledYears = rows.filter((row) => row.status !== ChampionshipYearStatus.SETTLED).map((row) => row.year);
    const [seasonsByYear, unfinished] = await Promise.all([
      this.deps.years.readSettleSeasons(rows.map((row) => row.year)),
      this.deps.years.findUnfinishedContests(unsettledYears, this.now()),
    ]);
    return rows.map((row) => ({
      ...row,
      settlesAt: championshipYearSettlesAt(seasonsByYear.get(row.year) ?? []),
      waitingOn: unfinished.filter((contest) => contest.championshipYear === row.year),
    }));
  }
}
