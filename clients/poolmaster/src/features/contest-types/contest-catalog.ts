import { useQuery } from '@tanstack/react-query';
import {
  getContestTypesCatalogOptions,
  getHowToPlayCatalogOptions,
  type ContestTypesCatalogResponse,
  type HowToPlayCatalogResponse,
} from '@/lib/api';

/**
 * How to Play's sports (#3977), as the API groups and orders them: each sport with its formats,
 * then each of its sport leagues with its own, one setup per format. The page shows it as sent.
 */
export type HowToPlayCatalogSport = HowToPlayCatalogResponse['sports'][number];

/** A sport league on How to Play: its name, URL segment (`?sport=golf&league=pga`) and formats. */
export type HowToPlayCatalogLeague = HowToPlayCatalogSport['leagues'][number];

/** One format on How to Play, a sport's or a sport league's: the setup that shows it. */
export type HowToPlayTile = HowToPlayCatalogSport['tiles'][number];

/**
 * Contest types' sports (#3977), as the API groups and orders them: each sport's sport leagues,
 * each with its formats and every setup of each. The page shows it as sent.
 */
export type ContestTypesCatalogSport = ContestTypesCatalogResponse['sports'][number];

/** A sport league's section on Contest types: its name, URL segment and tiles. */
export type ContestTypesCatalogLeague = ContestTypesCatalogSport['leagues'][number];

/** One format as a sport league offers it on Contest types: its leading setup, and its others. */
export type ContestTypeTile = ContestTypesCatalogLeague['tiles'][number];

/** A setup as a tile names it: its id, key, name, description and sport league. */
export type ContestCatalogSetup = HowToPlayTile['featured'];

/**
 * How to Play's contest types: one read for everyone, signed in or not. Don't use for: a league's
 * Contest types page, which lists every setup (`useContestTypesCatalogQuery`), or what a contest
 * is made from (Create contest reads its event's choices).
 */
export function useHowToPlayCatalogQuery() {
  return useQuery({
    ...getHowToPlayCatalogOptions(),
    select: (answer: HowToPlayCatalogResponse) => answer.sports,
    retry: false,
  });
}

/**
 * A league's Contest types page: every setup of every switched-on sport league, one read for
 * everyone. Don't use for: How to Play, which shows one setup per format (`useHowToPlayCatalogQuery`).
 */
export function useContestTypesCatalogQuery() {
  return useQuery({
    ...getContestTypesCatalogOptions(),
    select: (answer: ContestTypesCatalogResponse) => answer.sports,
    retry: false,
  });
}

/** How many contest types sport league sections list together: the number beside a sport on Contest types. */
export function contestTypeCount(leagues: readonly Pick<ContestTypesCatalogLeague, 'tiles'>[]) {
  return leagues.reduce((count, league) => count + league.tiles.length, 0);
}
