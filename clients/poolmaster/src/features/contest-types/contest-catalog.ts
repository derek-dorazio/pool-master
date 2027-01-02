import { useQuery } from '@tanstack/react-query';
import {
  getContestTypesCatalogOptions,
  getHowToPlayCatalogOptions,
  type ContestTypesCatalogResponse,
  type HowToPlayCatalogResponse,
} from '@/lib/api';

/** One way to play across every sport: the setup that shows it, and the sports and leagues that offer it. */
export type HowToPlayWay = HowToPlayCatalogResponse['waysToPlay'][number];

/** One format on How to Play, a sport's or a sport league's: the setup that shows it. */
export type HowToPlayTile = HowToPlayCatalogResponse['sports'][number]['tiles'][number];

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
 * How to Play's contest types: one read for everyone, signed in or not. Each sport's number of ways
 * to play is the sport chooser's `count`. Don't use for: a league's Contest types page, which lists
 * every setup (`useContestTypesCatalogQuery`), or what a contest is made from (Create contest reads
 * its event's choices).
 */
export function useHowToPlayCatalogQuery() {
  return useQuery({
    ...getHowToPlayCatalogOptions(),
    select: ({ sports, waysToPlay }: HowToPlayCatalogResponse) => ({
      sports: sports.map((sport) => ({ ...sport, count: sport.contestTypeCount })),
      waysToPlay,
    }),
  });
}

/** How to Play's answer as the page takes it. */
export type HowToPlayCatalog = NonNullable<ReturnType<typeof useHowToPlayCatalogQuery>['data']>;

/**
 * A league's Contest types page: every setup of every switched-on sport league, one read for
 * everyone. Don't use for: How to Play, which shows one setup per format (`useHowToPlayCatalogQuery`).
 */
export function useContestTypesCatalogQuery() {
  return useQuery({
    ...getContestTypesCatalogOptions(),
    select: ({ sports }: ContestTypesCatalogResponse) => sports.map((sport) => ({ ...sport, count: sport.contestTypeCount })),
  });
}

/** Contest types' sports as the page takes them: each one's number of tiles is the sport chooser's `count`. */
export type ContestTypesCatalog = NonNullable<ReturnType<typeof useContestTypesCatalogQuery>['data']>;
