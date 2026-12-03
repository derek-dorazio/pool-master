/**
 * The league championship (#863): every counted contest of every sport, in its Season's
 * championship year (#2021). Pure, so the championship service and the pages read alike.
 */
import { ChampionshipTile, CupWeight } from './enums';
import { rankTallies, type Ranked } from './cup-points';
import type { ContestSquadFinish } from './types';

/** The finish matrix's columns: 1st to 10th. */
export const CHAMPIONSHIP_MATRIX_PLACES = 10;

/**
 * A squad's medals over some finishes: its 1sts, 2nds and 3rds, and its finishes in the top ten
 * (#2022). Every medal count is this one, over whichever finishes the reader counts.
 */
export interface Medals {
  firsts: number;
  seconds: number;
  thirds: number;
  topTens: number;
}

/** The medals of finishes in these places, 1 best. */
export function medalsOf(places: readonly number[]): Medals {
  const inPlace = (place: number) => places.filter((each) => each === place).length;
  return {
    firsts: inPlace(1),
    seconds: inPlace(2),
    thirds: inPlace(3),
    topTens: places.filter((place) => place <= CHAMPIONSHIP_MATRIX_PLACES).length,
  };
}

/** A squad's championship year: its points and how often it finished in each place. */
export interface ChampionshipTally {
  squadId: string;
  /** Tenths of a point. */
  points: number;
  /** Finishes in 1st to 10th: `finishes[0]` counts 1sts. */
  finishes: number[];
  /** Finishes in 1st, 2nd or 3rd. */
  podiums: number;
  /** Its medals over the year's counted finishes. */
  medals: Medals;
  /** Counted contests the squad placed in. */
  played: number;
}

/**
 * Each squad's tally from a year's finishes. Every squad in `squadIds` has one, at 0 until it
 * places; a NOT_COUNTED contest's finishes are left out.
 */
export function tallyChampionship(
  squadIds: readonly string[],
  finishes: readonly Pick<ContestSquadFinish, 'squadId' | 'place' | 'points' | 'weight'>[],
): ChampionshipTally[] {
  const tallies = new Map<string, ChampionshipTally & { places: number[] }>(squadIds.map((squadId) => [squadId, {
    squadId,
    points: 0,
    finishes: Array.from({ length: CHAMPIONSHIP_MATRIX_PLACES }, () => 0),
    podiums: 0,
    medals: medalsOf([]),
    played: 0,
    places: [],
  }]));
  for (const finish of finishes) {
    const tally = tallies.get(finish.squadId);
    if (!tally || finish.weight === CupWeight.NOT_COUNTED) continue;
    tally.points += finish.points;
    tally.played += 1;
    tally.places.push(finish.place);
    if (finish.place <= CHAMPIONSHIP_MATRIX_PLACES) tally.finishes[finish.place - 1] += 1;
    if (finish.place <= 3) tally.podiums += 1;
  }
  return [...tallies.values()].map(({ places, ...tally }) => ({ ...tally, medals: medalsOf(places) }));
}

/** Ranks a championship year: more points, then more 1sts, then more 2nds; squads equal on all three share the place. */
export function rankChampionshipTallies<T extends ChampionshipTally>(tallies: readonly T[]): Ranked<T>[] {
  return rankTallies(tallies, (left, right) =>
    right.points - left.points
    || right.finishes[0] - left.finishes[0]
    || right.finishes[1] - left.finishes[1]);
}

/** One medal tile: the most any squad has of its count, and every squad holding it. */
export interface ChampionshipTileLeader {
  tile: ChampionshipTile;
  count: number;
  /** Every squad tied on the most; empty while nobody has any. */
  squadIds: string[];
}

const TILE_COUNTS: Record<ChampionshipTile, (tally: ChampionshipTally) => number> = {
  [ChampionshipTile.MOST_FIRSTS]: (tally) => tally.medals.firsts,
  [ChampionshipTile.MOST_SECONDS]: (tally) => tally.medals.seconds,
  [ChampionshipTile.MOST_THIRDS]: (tally) => tally.medals.thirds,
  [ChampionshipTile.MOST_PODIUMS]: (tally) => tally.podiums,
  [ChampionshipTile.MOST_TOP_TENS]: (tally) => tally.medals.topTens,
  [ChampionshipTile.MOST_PLAYED]: (tally) => tally.played,
};

/** The medal tiles in display order, each with its leaders in the tallies' order. */
export function championshipTiles(tallies: readonly ChampionshipTally[]): ChampionshipTileLeader[] {
  return Object.values(ChampionshipTile).map((tile) => {
    const countOf = TILE_COUNTS[tile];
    const count = Math.max(0, ...tallies.map(countOf));
    return {
      tile,
      count,
      squadIds: count === 0 ? [] : tallies.filter((tally) => countOf(tally) === count).map((tally) => tally.squadId),
    };
  });
}
