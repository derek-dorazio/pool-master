import type { ContestType, Sport } from '@poolmaster/contract';
import type { ContestTypeCatalogResponse } from '@/lib/api';

type CatalogSport = ContestTypeCatalogResponse['sports'][number];
type CatalogLeague = CatalogSport['leagues'][number];
type CatalogTile = CatalogSport['tiles'][number];
type CatalogSetup = CatalogTile['featured'];

/** A setup as the catalog names it: `<key> name` and `<key> description.`, its id given or the key's. */
export function catalogSetup(templateKey: string, id = `tpl-${templateKey}`): CatalogSetup {
  return { id, templateKey, name: `${templateKey} name`, description: `${templateKey} description.` };
}

/** One format's tile, led by `featured`, with the league's other setups of it. */
export function catalogTile(contestType: ContestType, featured: CatalogSetup, variations: CatalogSetup[] = []): CatalogTile {
  return { contestType, featured, variations };
}

/** A sport league's section, its URL segment its name in lower case with dashes. */
export function catalogLeague(sportLeagueId: string, name: string, tiles: CatalogTile[]): CatalogLeague {
  return { sportLeagueId, name, urlSegment: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), tiles };
}

/**
 * A sport as the catalog sends it, its URL segment given; its own tiles are each format once, led
 * by the first league to offer it, as the API sends them. A test that needs other sport tiles
 * passes them.
 */
export function catalogSport(sport: Sport, name: string, urlSegment: string, leagues: CatalogLeague[], tiles?: CatalogTile[]): CatalogSport {
  const sportTiles = tiles ?? leagues.flatMap((league) => league.tiles)
    .filter((tile, index, all) => all.findIndex((other) => other.contestType === tile.contestType) === index)
    .map((tile) => ({ ...tile, variations: [] }));
  return { sport, name, urlSegment, tiles: sportTiles, leagues };
}
