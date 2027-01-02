import type { ContestType, Sport } from '@poolmaster/contract';
import type { ContestTypesCatalogResponse } from '@/lib/api';

type CatalogSport = ContestTypesCatalogResponse['sports'][number];
type CatalogLeague = CatalogSport['leagues'][number];
type CatalogTile = CatalogLeague['tiles'][number];
type CatalogSetup = CatalogTile['featured'];

/**
 * A setup as Contest types names it: `<key> name` and `<key> description.`, its id given or the
 * key's. Its sport league is the section's that `catalogLeague` puts it in.
 */
export function catalogSetup(templateKey: string, id = `tpl-${templateKey}`): CatalogSetup {
  return { id, templateKey, name: `${templateKey} name`, description: `${templateKey} description.`, sportLeagueId: '' };
}

/** One format's tile, led by `featured`, with the league's other setups of it. */
export function catalogTile(contestType: ContestType, featured: CatalogSetup, variations: CatalogSetup[] = []): CatalogTile {
  return { contestType, featured, variations };
}

/**
 * A sport league's section, its URL segment its name in lower case with dashes, and each of its
 * setups named as its own, as the API sends them.
 */
export function catalogLeague(sportLeagueId: string, name: string, tiles: CatalogTile[]): CatalogLeague {
  const own = (setup: CatalogSetup) => ({ ...setup, sportLeagueId });
  return {
    sportLeagueId,
    name,
    urlSegment: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    tiles: tiles.map((tile) => ({ ...tile, featured: own(tile.featured), variations: tile.variations.map(own) })),
  };
}

/** A sport as Contest types gets it, its URL segment given, with its sport league sections. */
export function catalogSport(sport: Sport, name: string, urlSegment: string, leagues: CatalogLeague[]): CatalogSport {
  return { sport, name, urlSegment, contestTypeCount: leagues.flatMap((league) => league.tiles).length, leagues };
}
