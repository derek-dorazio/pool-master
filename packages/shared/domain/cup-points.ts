/**
 * Cup and championship points (#841, #863): what a squad's finish in a contest earns, and how a
 * set of squads ranks on what they earned. Pure, so league settings can preview a points table
 * and the cups and championship services score exactly alike.
 *
 * Points are carried in tenths of a point: two squads tied for 2nd on the STANDARD table each
 * earn (80 + 65) / 2 = 72.5, stored as 725, summed exactly and shown to one decimal.
 */
import { assertNever, CupTrophy, PodiumPlace, PointsProfileKind, PointsSource } from '@poolmaster/contract';
import { scoreRankOf } from './contest-scoring';
import { podiumPlaceFor } from './podium';

/** Tenths in a point. */
const TENTHS = 10;

/** The most places a league's custom points list; every place after them scores 0. */
export const CUSTOM_POINTS_MAX_PLACES = 50;
/** The most whole points one place can earn on a league's custom points. */
export const CUSTOM_POINTS_MAX = 1000;
/** How many places a points profile's preview shows. */
const POINTS_PREVIEW_PLACES = 10;
/** The ranked field a preview scores FIELD_BEATEN on, since its points depend on how many entered. */
export const POINTS_PREVIEW_ENTRY_COUNT = 12;

/** One place's whole points on a TABLE profile (`PlatformPointsProfilePlace`). */
export interface PointsProfilePlace {
  place: number;
  points: number;
}

/**
 * A points profile (#2035): a platform one (a code, no owner) or a league's own custom points (an
 * owner, no code). Select-only: nothing edits one, so a crowned cup and a closed year hold it by id.
 */
export interface PointsProfile {
  id: string;
  code: string | null;
  kind: PointsProfileKind;
  /** A TABLE profile's points for every place after its place rows. */
  pointsAfterTable: number;
  ownerLeagueId: string | null;
  /** A TABLE profile's places, 1st first; none for FIELD_BEATEN. */
  places: PointsProfilePlace[];
}

/** A platform points profile (#2483): one seeded by migration, which has a code and no owner. */
export type PlatformPointsProfile = PointsProfile & { code: string; ownerLeagueId: null };

/** Whether a profile is a platform one: a code and no owner (a database check holds the two together). */
export function isPlatformPointsProfile(profile: PointsProfile): profile is PlatformPointsProfile {
  return profile.code !== null && profile.ownerLeagueId === null;
}

/** Whole points one place earns on a profile, untied; `rankedEntryCount` serves FIELD_BEATEN. */
function placePoints(profile: PointsProfile, place: number, rankedEntryCount: number): number {
  switch (profile.kind) {
    case PointsProfileKind.TABLE:
      return profile.places.find((row) => row.place === place)?.points ?? profile.pointsAfterTable;
    case PointsProfileKind.FIELD_BEATEN:
      return Math.max(0, rankedEntryCount - place + 1);
    default:
      return assertNever(profile.kind);
  }
}

/** What the first places earn on a profile, in a field of `POINTS_PREVIEW_ENTRY_COUNT`: the settings preview. */
export function pointsProfilePreview(profile: PointsProfile): PointsProfilePlace[] {
  return Array.from({ length: POINTS_PREVIEW_PLACES }, (_, index) => ({
    place: index + 1,
    points: placePoints(profile, index + 1, POINTS_PREVIEW_ENTRY_COUNT),
  }));
}

/**
 * What a league's points are (#4267): a platform profile it picked, or its own points, 1st place
 * first. The championship settings answer and save this; a league's own profile id is never sent.
 */
export type LeaguePointsChoice =
  | { pointsSource: typeof PointsSource.PROFILE; platformPointsProfileId: string }
  | { pointsSource: typeof PointsSource.CUSTOM; customPoints: number[] };

/** The choice a league on `profile` has made. */
export function pointsChoiceOf(profile: PointsProfile): LeaguePointsChoice {
  return isPlatformPointsProfile(profile)
    ? { pointsSource: PointsSource.PROFILE, platformPointsProfileId: profile.id }
    : { pointsSource: PointsSource.CUSTOM, customPoints: [...profile.places].sort((left, right) => left.place - right.place).map((row) => row.points) };
}

/** Whether two choices are the same one: the same platform profile, or the same points place for place. */
export function isSamePointsChoice(left: LeaguePointsChoice, right: LeaguePointsChoice): boolean {
  if (left.pointsSource === PointsSource.PROFILE) {
    return right.pointsSource === PointsSource.PROFILE && left.platformPointsProfileId === right.platformPointsProfileId;
  }
  return right.pointsSource === PointsSource.CUSTOM
    && left.customPoints.length === right.customPoints.length
    && left.customPoints.every((points, index) => points === right.customPoints[index]);
}

/** Custom points as a profile's places: the first is 1st place. */
export function customPointsPlaces(customPoints: readonly number[]): PointsProfilePlace[] {
  return customPoints.map((points, index) => ({ place: index + 1, points }));
}

/** Whether no place earns more than the one above it, the one rule of custom points the request's schema cannot hold. */
export function areCustomPointsInOrder(customPoints: readonly number[]): boolean {
  return customPoints.every((points, index) => index === 0 || points <= (customPoints[index - 1] ?? points));
}

/** One squad's finish in one contest: its best entry's place, how many squads are tied there, and the ranked field. */
export interface SquadContestFinish {
  squadId: string;
  /** 1 is best; tied entries share the place. */
  place: number;
  /** Squads tied at the place, this one included; a squad's own entries never count twice (#4624). */
  tiedCount: number;
  /** Entries ranked in the contest. */
  rankedEntryCount: number;
}

/**
 * The points a finish earns on a profile, in tenths (#2035: the one computation of a finish's
 * points): squads tied at a place split the points of the places they cover (two tied for 2nd share 2nd
 * and 3rd), one place a squad (#4624). Every contest counts x1 (#2023). Rounded to the tenth.
 */
export function pointsOf(
  profile: PointsProfile,
  finish: Pick<SquadContestFinish, 'place' | 'tiedCount' | 'rankedEntryCount'>,
): number {
  let covered = 0;
  for (let place = finish.place; place < finish.place + finish.tiedCount; place++) {
    covered += placePoints(profile, place, finish.rankedEntryCount);
  }
  return Math.round((covered * TENTHS) / finish.tiedCount);
}

/** One ranked entry of a settled contest. */
export interface RankedContestEntry {
  squadId: string;
  position: number;
}

/**
 * Each squad's finish in a contest, from its best entry (#841, #863): a squad with two entries
 * scores once, from the better place. Every entry still holds its place, so a squad's second
 * entry pushes the others down as it would on the leaderboard. The tie it splits points over is
 * between squads: its own entries at one place count once (#4624).
 */
export function squadContestFinishes(entries: readonly RankedContestEntry[]): SquadContestFinish[] {
  const squadsAt = new Map<number, Set<string>>();
  for (const entry of entries) {
    squadsAt.set(entry.position, (squadsAt.get(entry.position) ?? new Set<string>()).add(entry.squadId));
  }
  const best = new Map<string, number>();
  for (const entry of entries) {
    const current = best.get(entry.squadId);
    if (current === undefined || entry.position < current) {
      best.set(entry.squadId, entry.position);
    }
  }
  return [...best].map(([squadId, place]) => ({
    squadId,
    place,
    tiedCount: squadsAt.get(place)?.size ?? 1,
    rankedEntryCount: entries.length,
  }));
}

/** A squad's running total in a cup or a championship year. */
export interface CupTally {
  squadId: string;
  /** Tenths of a point. */
  points: number;
  /** Contests the squad won, alone or tied. */
  wins: number;
  /** Contests the squad finished 1st, 2nd or 3rd. */
  podiums: number;
}

/** A ranked tally: its place, whether another tally shares it (#2022: the one fact a screen reads), and the place as shown. */
export type Ranked<T> = T & { position: number; tied: boolean; displayPosition: string };
export type RankedCupTally<T extends CupTally> = Ranked<T>;

/**
 * Each row marked `tied` when another row holds its place (#2022): the one rule for `tied`, for a
 * ranked tally, a crowned cup's frozen places and every contest board alike. An unplaced row is
 * not tied. It needs every placed row of the standings: given a subset (one entry, a filtered
 * view), a place shared with a row left out would read as not tied.
 */
export function markSharedPlaces<T extends { position: number | null }>(rows: readonly T[]): Array<T & { tied: boolean }> {
  const holders = new Map<number, number>();
  for (const row of rows) {
    if (row.position !== null) holders.set(row.position, (holders.get(row.position) ?? 0) + 1);
  }
  return rows.map((row) => ({ ...row, tied: row.position !== null && (holders.get(row.position) ?? 0) > 1 }));
}

/**
 * Ranks tallies best first by `compare` (negative when the left is ahead); tallies it calls equal
 * share the place, standard competition ranking (1, T2, T2, 4) labelled by `scoreRankOf`. The input
 * order breaks no tie, but is kept among tallies sharing one. The one ranker for anything ranked by
 * a comparison rather than a sorted score: cup and championship tallies, squares boxes won,
 * survivor weeks and seasons (#2632).
 */
export function rankTallies<T>(tallies: readonly T[], compare: (left: T, right: T) => number): Ranked<T>[] {
  const sorted = [...tallies].sort(compare);
  const placed = sorted.map((tally) => ({ ...tally, position: 1 + sorted.filter((other) => compare(other, tally) < 0).length }));
  return markSharedPlaces(placed).map((tally) => ({ ...tally, displayPosition: scoreRankOf(tally.position, tally.tied).displayPosition }));
}

/** Ranks squads in a cup: more points, then more wins, then more podiums; squads equal on all three share the place. */
export function rankCupTallies<T extends CupTally>(tallies: readonly T[]): RankedCupTally<T>[] {
  return rankTallies(tallies, (left, right) =>
    right.points - left.points || right.wins - left.wins || right.podiums - left.podiums);
}

const TROPHY_BY_PODIUM_PLACE: Readonly<Record<PodiumPlace, CupTrophy>> = {
  [PodiumPlace.FIRST]: CupTrophy.CHAMPION,
  [PodiumPlace.SECOND]: CupTrophy.RUNNER_UP,
  [PodiumPlace.THIRD]: CupTrophy.THIRD,
};

/** A cup's or a championship year's podium place: none at 0 points, where nothing has counted for the squad. */
export function tallyPodiumPlace(tally: { position: number; points: number }): PodiumPlace | null {
  return podiumPlaceFor(tally.points > 0 ? tally.position : null);
}

/**
 * The trophy a final place takes, for a crowned cup and a championship year that is over alike:
 * its podium place's.
 */
export function trophyForPlace(position: number, points: number): CupTrophy | null {
  const place = tallyPodiumPlace({ position, points });
  return place === null ? null : TROPHY_BY_PODIUM_PLACE[place];
}

/** How far a tally is behind the points of 1st, in tenths of a point; 0 in 1st. */
export function pointsBehindFirst(firstPoints: number, points: number): number {
  return firstPoints - points;
}

/** A ranked row's place on the podium, and what a sole leader leads by. */
export interface PodiumStanding {
  /** Null below 3rd and at 0 points. */
  podiumPlace: PodiumPlace | null;
  /** Tenths of a point the one row in 1st is ahead of the next; null on every other row, when 1st is shared, and with no other row. */
  leadMargin: number | null;
}

/** Every row of one cup or championship ranking with its podium place and, on a sole leader's, its lead over the next row (#4392). */
export function withPodium<T extends { position: number; points: number }>(ranking: readonly T[]): Array<T & PodiumStanding> {
  const placed = ranking.map((row) => ({ ...row, podiumPlace: tallyPodiumPlace(row) }));
  const isLeadShared = placed.filter((row) => row.podiumPlace === PodiumPlace.FIRST).length > 1;
  const chasers = placed.filter((row) => row.position > 1).map((row) => row.points);
  return placed.map((row) => ({
    ...row,
    leadMargin: row.podiumPlace !== PodiumPlace.FIRST || isLeadShared || chasers.length === 0
      ? null
      : pointsBehindFirst(row.points, Math.max(...chasers)),
  }));
}
