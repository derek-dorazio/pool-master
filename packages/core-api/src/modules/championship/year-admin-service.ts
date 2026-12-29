/**
 * The root admin's Championship years page (#2666): every global championship year, its status,
 * when it settles and what it waits on. Read only: the hourly year check settles a year on its own,
 * and nothing here changes one. The settle date is `championshipYearSettlesAt`, the one computation
 * the check reads; the waiting contests are the check's own read of the contests not yet final.
 */

import type { ChampionshipYearRepository, ChampionshipYearUnfinishedContest, ContestYearReader, LeagueRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { ChampionshipYearStatus, championshipYearSettlesAt } from '@poolmaster/shared/domain';
import type { SettleSeasons } from './settle-seasons';

/** A counted contest that holds a year, with its league's name. */
export interface ChampionshipYearWaitingContest extends Pick<ChampionshipYearUnfinishedContest, 'id' | 'name' | 'status' | 'leagueId'> {
  leagueName: string;
}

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
  waitingOn: ChampionshipYearWaitingContest[];
}

export interface ChampionshipYearAdminServiceDeps {
  years: Pick<ChampionshipYearRepository, 'findAll'>;
  settleSeasons: Pick<SettleSeasons, 'readSettleSeasons'>;
  contestYears: Pick<ContestYearReader, 'findUnfinishedOfYears'>;
  /** The names of the waiting contests' leagues. */
  leagues: Pick<LeagueRepository, 'findNames'>;
  now: Clock;
}

export class ChampionshipYearAdminService {
  private readonly now: Clock;

  constructor(private readonly deps: ChampionshipYearAdminServiceDeps) {
    this.now = deps.now;
  }

  /** Every year, newest first, in the same few reads however many years there are. */
  async listYears(): Promise<ChampionshipYearAdminView[]> {
    const rows = await this.deps.years.findAll();
    const unsettledYears = rows.filter((row) => row.status !== ChampionshipYearStatus.SETTLED).map((row) => row.year);
    const [seasonsByYear, unfinished] = await Promise.all([
      this.deps.settleSeasons.readSettleSeasons(rows.map((row) => row.year)),
      this.deps.contestYears.findUnfinishedOfYears(unsettledYears, this.now()),
    ]);
    const leagueNames = new Map((await this.deps.leagues.findNames([...new Set(unfinished.map((contest) => contest.leagueId))])).map((league) => [league.id, league.name]));
    return rows.map((row) => ({
      ...row,
      settlesAt: championshipYearSettlesAt(seasonsByYear.get(row.year) ?? []),
      waitingOn: unfinished.filter((contest) => contest.championshipYear === row.year).flatMap(({ id, name, status, leagueId }) => {
        const leagueName = leagueNames.get(leagueId);
        // A league deleted between the two reads took its contests with it.
        return leagueName === undefined ? [] : [{ id, name, status, leagueId, leagueName }];
      }),
    }));
  }
}
