import type { MyLeagueEntry } from '../../packages/core-api/src/modules/contests/service';

/** The viewer's entries and the places of those that have one, as `listMyLeagueEntries` answers them (#3317). */
export function flatMyEntries(mine: readonly MyLeagueEntry[]) {
  return {
    entries: [...mine],
    places: mine.flatMap(({ place }) => (place === null ? [] : [place])),
  };
}
