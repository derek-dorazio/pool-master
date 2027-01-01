/**
 * A championship year that is over, from the rows its close saved and nothing else (#3971). Its
 * dependencies carry no in-season read, so a finish, contest or profile cannot be read for a closed
 * year here (rules/domain-model-concepts.md §1 *A closed year is read from its own record*).
 */
import type { ClosedYearChampionship, ClosedYearReader, ClosedYearSquadRow } from '@poolmaster/shared/db';
import { championshipTallyOf, markSharedPlaces, pointsBehindFirst, type Squad, withPodium } from '@poolmaster/shared/domain';
import { type ChampionshipYearSummaryView, type ChampionshipYearView, type SquadChampionshipYearView, squadsNamed, standingView, tileViews } from './championship-views';

export interface ClosedChampionshipReaderDeps {
  closedYears: Pick<ClosedYearReader, 'findChampionship' | 'findChampions' | 'findSquadYear' | 'findSquadYears'>;
}

/** A squad's row of every closed year of the league, and which of those years were played. */
export interface ClosedSquadYears {
  years: SquadChampionshipYearView[];
  /** The closed years a counted contest went final in: a squad's history leaves out one nobody played, unless a cup was. */
  playedYears: ReadonlySet<number>;
}

/** The league's closed years with their champions, and which of its years are closed. */
export interface ClosedYearSummaries {
  /** Every closed year of the league, whether or not it was played. */
  closedYears: number[];
  years: ChampionshipYearSummaryView[];
}

export class ClosedChampionshipReader {
  constructor(private readonly deps: ClosedChampionshipReaderDeps) {}

  /**
   * One closed year's standings, tiles and progress, naming `leagueSquads`; null when the league
   * has not closed it: the Championship page.
   * Don't use for: an open year (`OpenChampionshipReader.readYear`).
   */
  async readYear(leagueId: string, year: number, leagueSquads: readonly Squad[]): Promise<ChampionshipYearView | null> {
    const closed = await this.deps.closedYears.findChampionship({ leagueId, championshipYear: year });
    return closed === null ? null : closedYearView(leagueId, closed, leagueSquads);
  }

  /**
   * One squad's row of one closed year; null when the league has not closed it: a year on its squad page.
   * Don't use for: an open year (`OpenChampionshipReader.readYear`), or every year (`readSquadYears`).
   */
  async readSquadYear(leagueId: string, squad: Squad, year: number): Promise<SquadChampionshipYearView | null> {
    const closed = await this.deps.closedYears.findSquadYear({ leagueId, championshipYear: year }, squad.id);
    return closed === null ? null : closedSquadYear(closed, squad);
  }

  /**
   * One squad's row of every closed year of the league, played or not: the closed part of its whole
   * history, and which of the league's years are closed.
   * Don't use for: the open years (`openYearsStandings`), or one year (`readSquadYear`).
   */
  async readSquadYears(leagueId: string, squad: Squad): Promise<ClosedSquadYears> {
    const closed = await this.deps.closedYears.findSquadYears(leagueId, squad.id);
    return {
      years: closed.map((row) => closedSquadYear(row, squad)),
      playedYears: new Set(closed.filter((row) => row.contestsCounted > 0).map((row) => row.championshipYear)),
    };
  }

  /**
   * Every closed year that was played with its champions, naming `leagueSquads`: the closed part of
   * the All years list and of the record book's championships.
   * Don't use for: the open years' leaders (`openYearLeaders`).
   */
  async readChampions(leagueId: string, leagueSquads: readonly Squad[]): Promise<ClosedYearSummaries> {
    const closed = await this.deps.closedYears.findChampions(leagueId);
    return {
      closedYears: closed.map((row) => row.championshipYear),
      years: closed.filter((row) => row.wasPlayed).map((row) => ({ year: row.championshipYear, isOver: true, leaders: squadsNamed(row.championSquadIds, leagueSquads) })),
    };
  }
}

/** One squad's row of a closed year, from the row its close saved. */
function closedSquadYear(row: ClosedYearSquadRow, squad: Squad): SquadChampionshipYearView {
  return {
    year: row.championshipYear,
    isOver: true,
    championship: row.standing === null ? null : {
      cupName: row.cupName,
      isOver: true,
      standing: standingView(squad, { ...championshipTallyOf({ ...row.standing, squadId: squad.id }), position: row.standing.position, tied: row.standing.tied, displayPosition: row.standing.displayPosition }, null),
      squadCount: row.squadCount,
      pointsBehindLeader: pointsBehindFirst(row.leaderPoints, row.standing.points),
      contestsCounted: row.contestsCounted,
      contestsToGo: 0,
    },
  };
}

/**
 * A closed year as its close saved it: its places, points and place counts, squads level on a
 * place by name. Only the squads' names are read as they are now.
 */
function closedYearView(leagueId: string, closed: ClosedYearChampionship, leagueSquads: readonly Squad[]): ChampionshipYearView {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  const nameOf = (squadId: string): string => squadById.get(squadId)?.name ?? '';
  const ranked = markSharedPlaces(closed.standings)
    .sort((left, right) => left.position - right.position || nameOf(left.squadId).localeCompare(nameOf(right.squadId)))
    .map((row) => ({ ...championshipTallyOf(row), position: row.position, tied: row.tied, displayPosition: row.displayPosition }));
  return {
    leagueId,
    year: closed.championshipYear,
    cupName: closed.cupName,
    isOver: true,
    contestsCounted: closed.contestsCounted,
    contestsToGo: 0,
    standings: withPodium(ranked.flatMap((row) => {
      const squad = squadById.get(row.squadId);
      return squad === undefined ? [] : [standingView(squad, row, null)];
    })),
    tiles: tileViews(ranked, squadById),
  };
}
