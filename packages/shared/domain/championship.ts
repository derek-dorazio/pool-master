/**
 * The league championship (#863): every counted contest of every sport, in its Season's
 * championship year (#2021). Pure, so the championship service and the pages read alike.
 */
import { podiumPlaceFor } from './podium';
import { assertNever, ChampionshipCounting, ChampionshipTile, ContestResultCount, type ContestType, RecordType, type SquadStatus } from '@poolmaster/contract';
import { pointsOf, rankTallies, type PointsProfile, type Ranked } from './cup-points';
import type { ContestTypeDefinition } from './contest-type-definition';
import type { ContestSquadFinish } from './types';
import { itemAt } from './list-picks';
import { isActiveSquad } from './squad-status';

/**
 * Which finishes a league championship counts (#2035): a platform profile the league picks, which a
 * closed year freezes by id. It governs the championship only.
 */
export interface ChampionshipProfile {
  id: string;
  code: string;
  counting: ChampionshipCounting;
}

/** The profiles a championship year is scored under: the league's while open, the frozen ones once closed. */
export interface ChampionshipYearProfiles {
  points: PointsProfile;
  championship: ChampionshipProfile;
}

/** A last place needs at least this many squads in the contest, so a two-squad contest's 2nd is not "last" (the record book). */
export const LAST_PLACE_MIN_SQUADS = 3;

/** Whether the squad placed in the championship year: every active squad has a row, with nothing played until it places. */
export function isPlacedInChampionship(standing: { played: number }): boolean {
  return standing.played > 0;
}

/**
 * A championship year's counted finishes, each with the points it earns (#2035): every finish, or
 * only those of contests that count in a cup (`cupContestIds`, the API's one answer), scored on the
 * year's points profile. The one place a finish's championship points are worked out.
 */
export function countedChampionshipFinishes<T extends Pick<ContestSquadFinish, 'contestId' | 'place' | 'tiedCount' | 'rankedEntryCount'>>(
  profiles: ChampionshipYearProfiles,
  finishes: readonly T[],
  cupContestIds: ReadonlySet<string>,
): Array<T & { points: number }> {
  return finishes
    .filter((finish) => countsInChampionship(profiles.championship, finish.contestId, cupContestIds))
    .map((finish) => ({ ...finish, points: pointsOf(profiles.points, finish) }));
}

/** Whether a contest's finishes count in a championship under its profile. */
export function countsInChampionship(profile: ChampionshipProfile, contestId: string, cupContestIds: ReadonlySet<string>): boolean {
  switch (profile.counting) {
    case ChampionshipCounting.ALL_FINISHES:
      return true;
    case ChampionshipCounting.CUP_CONTESTS:
      return cupContestIds.has(contestId);
    default:
      return assertNever(profile.counting);
  }
}

/** The contest types whose final contests rank their entries (`ranksEntries`), and so have finishes: what a read of contests by who placed is narrowed to. */
export function rankingContestTypes(definitions: readonly Pick<ContestTypeDefinition, 'code' | 'ranksEntries'>[]): ContestType[] {
  return definitions.filter((definition) => definition.ranksEntries).map((definition) => definition.code);
}

/**
 * How a final contest counts in its championship year (#837, #2022, #2035): a contest whose
 * type ranks no entries never does (squares, which has winners but no finishing order); one nobody placed in has no result; any
 * other counts when the year's championship profile counts it (`countsInChampionship`). The one
 * computation, read by a year's contest list and saved by the year close.
 */
export function contestResultCountOf(contest: { typeDefinition: Pick<ContestTypeDefinition, 'ranksEntries'>; finishCount: number; counted: boolean }): ContestResultCount {
  if (!contest.typeDefinition.ranksEntries) return ContestResultCount.NOT_IN_CHAMPIONSHIP;
  if (contest.finishCount === 0) return ContestResultCount.NO_RESULT;
  return contest.counted ? ContestResultCount.COUNTED : ContestResultCount.NOT_COUNTED;
}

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
 * A squad's tally from how often it finished in each of 1st to 10th, as a closed year's row holds
 * it: its podiums and medals are those counts, so the row stores neither.
 * Don't use for: an open year, tallied from its finishes (`tallyChampionship`).
 */
export function championshipTallyOf(row: { squadId: string; points: number; placeCounts: readonly number[]; played: number }): ChampionshipTally {
  const [firsts = 0, seconds = 0, thirds = 0] = row.placeCounts;
  return {
    squadId: row.squadId,
    points: row.points,
    finishes: [...row.placeCounts],
    podiums: firsts + seconds + thirds,
    medals: { firsts, seconds, thirds, topTens: row.placeCounts.reduce((sum, count) => sum + count, 0) },
    played: row.played,
  };
}

/**
 * Each squad's tally from a year's finishes. Every squad in `squadIds` has one, at 0 until it
 * places; every finish counts (#2023).
 */
export function tallyChampionship(
  squadIds: readonly string[],
  finishes: readonly (Pick<ContestSquadFinish, 'squadId' | 'place'> & { points: number })[],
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
    if (!tally) continue;
    tally.points += finish.points;
    tally.played += 1;
    tally.places.push(finish.place);
    if (finish.place <= CHAMPIONSHIP_MATRIX_PLACES) tally.finishes[finish.place - 1] = itemAt(tally.finishes, finish.place - 1, 'place count') + 1;
    if (podiumPlaceFor(finish.place) !== null) tally.podiums += 1;
  }
  return [...tallies.values()].map(({ places, ...tally }) => ({ ...tally, medals: medalsOf(places) }));
}

/** Ranks a championship year: more points, then more 1sts, then more 2nds; squads equal on all three share the place. */
export function rankChampionshipTallies<T extends ChampionshipTally>(tallies: readonly T[]): Ranked<T>[] {
  return rankTallies(tallies, (left, right) =>
    right.points - left.points
    || itemAt(right.finishes, 0, '1sts count') - itemAt(left.finishes, 0, '1sts count')
    || itemAt(right.finishes, 1, '2nds count') - itemAt(left.finishes, 1, '2nds count'));
}

/** A squad as a championship year ranks it: named, and active or not. */
export interface ChampionshipYearSquad {
  id: string;
  name: string;
  status: SquadStatus;
}

/**
 * The squads a championship year ranks while it is worked out from its finishes, in name order:
 * every active squad, at 0 until it places, and an inactive one once it has placed in a counted
 * contest. The one rule for who is in a year's standings, shared by the open year's page and the
 * year close, so a year's standings do not move at the moment it closes.
 * Don't use for: a closed year. Its squads are the ones its close stored.
 */
function championshipYearSquads(squads: readonly ChampionshipYearSquad[], counted: readonly Pick<ContestSquadFinish, 'squadId'>[]): ChampionshipYearSquad[] {
  const placed = new Set(counted.map((finish) => finish.squadId));
  return squads
    .filter((squad) => isActiveSquad(squad) || placed.has(squad.id))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * A championship year's standings from its counted finishes (in the order their contests settled):
 * `championshipYearSquads` tallied and ranked. Squads level on every count share a place and are
 * listed by name.
 * Don't use for: a closed year. Its places are the ones its close stored.
 */
export function rankChampionshipYear(
  squads: readonly ChampionshipYearSquad[],
  counted: readonly (Pick<ContestSquadFinish, 'squadId' | 'place'> & { points: number })[],
): Ranked<ChampionshipTally>[] {
  return rankChampionshipTallies(tallyChampionship(championshipYearSquads(squads, counted).map((squad) => squad.id), counted));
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

/** The Hall of Lame's records (#873): shown below the record book, and hidden with the league's setting. */
const HALL_OF_LAME_RECORD_TYPES: readonly RecordType[] = [
  RecordType.MOST_RUNNER_UPS,
  RecordType.MOST_FOURTHS,
  RecordType.MOST_LAST_PLACES,
  RecordType.LONGEST_DROUGHT,
];

/** Whether a record type belongs to the Hall of Lame. */
export function isHallOfLameRecord(type: RecordType): boolean {
  return HALL_OF_LAME_RECORD_TYPES.includes(type);
}

/** Whether a year has anything for the All years summary to show (#4392): a champion, or a leader while it runs, or a cup that is shown. */
export function hasYearToShow(year: { champions: readonly unknown[]; shownCups: readonly unknown[] }): boolean {
  return year.champions.length > 0 || year.shownCups.length > 0;
}
