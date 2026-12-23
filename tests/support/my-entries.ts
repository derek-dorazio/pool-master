import type { MyLeagueEntries } from '../../packages/core-api/src/modules/contests/service';

/** The viewer's entries and their places, flattened across the contests the answer groups them by (#3317). */
export function flatMyEntries(mine: MyLeagueEntries) {
  const rows = mine.contests.flatMap((contest) => contest.entries);
  return {
    entries: rows.map(({ entry }) => entry),
    places: rows.flatMap(({ place }) => (place === null ? [] : [place])),
  };
}
