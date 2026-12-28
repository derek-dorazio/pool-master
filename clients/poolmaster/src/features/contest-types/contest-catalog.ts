import { useQuery } from '@tanstack/react-query';
import { getContestTypeCatalogOptions, type ContestTypeCatalogResponse } from '@/lib/api';

/**
 * The contest types catalog (#3977), as the API groups and orders it: each sport with its formats
 * (How to Play's tiles), then each of its sport leagues with its own tiles. The pages show it as
 * sent; they group, filter and order nothing.
 */
export type ContestCatalogSport = ContestTypeCatalogResponse['sports'][number];

/** A sport league's section: its name, URL segment (`?sport=golf&league=pga`) and tiles. */
export type ContestCatalogLeague = ContestCatalogSport['leagues'][number];

/** One format as a sport or a sport league offers it: its leading setup, and the league's others of it. */
export type ContestTypeTile = ContestCatalogSport['tiles'][number];

/** A setup as a tile names it: its id, key, name and description. */
export type ContestCatalogSetup = ContestTypeTile['featured'];

/**
 * The contest types pages' catalog: How to Play and a league's Contest types. One read for
 * everyone, signed in or not. Don't use for: what a contest is made from (Create contest reads its
 * event's choices whole).
 */
export function useContestTypeCatalogQuery() {
  return useQuery({
    ...getContestTypeCatalogOptions(),
    select: (answer: ContestTypeCatalogResponse) => answer.sports,
    retry: false,
  });
}

/** How many contest types sport league sections list together: the number beside a sport on Contest types. */
export function contestTypeCount(leagues: readonly Pick<ContestCatalogLeague, 'tiles'>[]) {
  return leagues.reduce((count, league) => count + league.tiles.length, 0);
}
