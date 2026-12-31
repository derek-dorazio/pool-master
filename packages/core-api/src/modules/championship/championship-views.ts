/**
 * What a championship year looks like to the pages that show it, whichever reader it came from: the
 * closed one's saved rows (`ClosedChampionshipReader`) or the open one's finishes (`OpenChampionshipReader`).
 */
import { type ChampionshipTally, type ChampionshipTile, championshipTiles, type Medals, pointsBehindFirst, type PodiumStanding, type Ranked, type Squad } from '@poolmaster/shared/domain';

export class ChampionshipLeagueNotFoundError extends Error {
  readonly code = 'LEAGUE_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'ChampionshipLeagueNotFoundError';
  }
}

/** One squad's place in a championship year. */
export interface ChampionshipStandingView {
  squad: Squad;
  position: number;
  /** Whether another squad shares this place. */
  tied: boolean;
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
  /** Finishes in 1st to 10th: `finishes[0]` counts 1sts. */
  finishes: number[];
  podiums: number;
  /** Its medals over the year's counted finishes (`medalsOf`). */
  medals: Medals;
  played: number;
  /** Places gained (positive) or lost since before the year's latest counted contest; null until two have counted, and once the year is over. */
  movement: number | null;
}

/** One squad's place in a whole year's standings, which also know the podium and the lead. */
export interface ChampionshipRankedView extends ChampionshipStandingView, PodiumStanding {}

export interface ChampionshipTileView {
  tile: ChampionshipTile;
  count: number;
  squads: Squad[];
}

export interface ChampionshipYearView {
  leagueId: string;
  year: number;
  cupName: string;
  /**
   * True once the league's year is closed (#2021): every contest in it final and every Season slot
   * of it finished, whatever the calendar says. The championship is then decided.
   */
  isOver: boolean;
  /** Counted contests of the year that went final. */
  contestsCounted: number;
  /** The year's open and live counted contests; 0 once it is over. */
  contestsToGo: number;
  standings: ChampionshipRankedView[];
  tiles: ChampionshipTileView[];
}

export interface ChampionshipYearSummaryView {
  year: number;
  isOver: boolean;
  /** The squads in 1st, several on a tie: the champions once the year is over, the leaders before. */
  leaders: Squad[];
}

/** One squad's row of a championship year, with what names and measures it. */
export interface SquadChampionshipPlaceView {
  cupName: string;
  isOver: boolean;
  standing: ChampionshipStandingView;
  squadCount: number;
  /** Tenths of a point behind 1st. */
  pointsBehindLeader: number;
  contestsCounted: number;
}

/** The same row for the squad's own page of the year, which also shows how much of the year is left. */
export interface SquadChampionshipView extends SquadChampionshipPlaceView {
  contestsToGo: number;
}

/** A championship year as a list of a squad's years shows it: its place, and not how much of the year is left. */
export interface SquadChampionshipYearPlaceView {
  year: number;
  /** True once the league's year is closed (#2021), whether or not the squad has a row in it. */
  isOver: boolean;
  /** Null for a squad with no row in the year's standings. */
  championship: SquadChampionshipPlaceView | null;
}

/** A championship year as one squad's page of it shows it. */
export interface SquadChampionshipYearView extends SquadChampionshipYearPlaceView {
  /** Null for a squad with no row in the year's standings. */
  championship: SquadChampionshipView | null;
}

/** One squad's place in a championship year, out of the year's standings: a list of a squad's years. */
export function squadPlaceInYear(year: Omit<ChampionshipYearView, 'contestsToGo'>, squadId: string): SquadChampionshipYearPlaceView {
  const standing = year.standings.find((row) => row.squad.id === squadId);
  return {
    year: year.year,
    isOver: year.isOver,
    championship: standing === undefined ? null : {
      cupName: year.cupName,
      isOver: year.isOver,
      standing,
      squadCount: year.standings.length,
      pointsBehindLeader: pointsBehindFirst(Math.max(...year.standings.map((row) => row.points)), standing.points),
      contestsCounted: year.contestsCounted,
    },
  };
}

/** One squad's row of a championship year, for the views that read the whole year once for many squads. */
export function squadChampionshipYearOf(year: ChampionshipYearView, squadId: string): SquadChampionshipYearView {
  const place = squadPlaceInYear(year, squadId);
  return { ...place, championship: place.championship === null ? null : { ...place.championship, contestsToGo: year.contestsToGo } };
}

/** A ranked tally as the standings show it. */
export function standingView(squad: Squad, row: Ranked<ChampionshipTally>, movement: number | null): ChampionshipStandingView {
  return {
    squad,
    position: row.position,
    tied: row.tied,
    displayPosition: row.displayPosition,
    points: row.points,
    finishes: row.finishes,
    podiums: row.podiums,
    medals: row.medals,
    played: row.played,
    movement,
  };
}

/** The medal tiles of ranked standings, each naming its leaders in standings order. */
export function tileViews(ranked: readonly ChampionshipTally[], squadById: ReadonlyMap<string, Squad>): ChampionshipTileView[] {
  return championshipTiles(ranked).map((tile) => ({
    tile: tile.tile,
    count: tile.count,
    squads: tile.squadIds.flatMap((squadId) => squadById.get(squadId) ?? []),
  }));
}

/** The squads of the ids, in name order: who leads or won a year. */
export function squadsNamed(squadIds: readonly string[], leagueSquads: readonly Squad[]): Squad[] {
  return leagueSquads
    .filter((squad) => squadIds.includes(squad.id))
    .sort((left, right) => left.name.localeCompare(right.name));
}
