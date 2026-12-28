import type { ContestType, Sport } from '@poolmaster/contract';
import type { ContestConfigTemplateDto, SportDto, SportLeagueDto, SportLeagueListResponse } from '@/lib/api';

/**
 * One contest type on the contest types pages (#803): a format as one sport league offers it. It
 * is led by the first template the API lists for that format (the default when the league has
 * one) and lists the league's other templates of that format as variations, whatever slots each
 * covers (#2010).
 */
export interface ContestTypeTile {
  key: string;
  contestType: ContestType;
  featured: ContestConfigTemplateDto;
  variations: ContestConfigTemplateDto[];
}

/**
 * A sport league's contest types on Contest types: its own templates (#1825: every template has one
 * league), with its name (what the page calls it, as How to Play does) and stored URL segment
 * (`?sport=golf&league=pga`), as the sport league list gives them.
 */
export type ContestCatalogLeague = Pick<SportLeagueDto, 'name' | 'urlSegment'> & {
  sportLeagueId: string;
  tiles: ContestTypeTile[];
};

/**
 * One sport's section: the sport and its URL segment (its name in the page's link, `?sport=golf`)
 * as the API sends a sport, its name as a sport league carries it, and the section's groups.
 */
export type ContestCatalogSport<Group> = Pick<SportDto, 'sport' | 'urlSegment'> & {
  name: SportLeagueDto['sportName'];
  groups: Group[];
};

function groupBy<Item>(items: readonly Item[], keyOf: (item: Item) => string) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()];
}

/**
 * One tile per format, each led by the first template the API lists for it (its default when
 * there is one), the format's other templates as its variations.
 * The API lists a league's templates in the catalog order (#3140): its formats in its own format
 * order, each format's default first, so the tiles keep it. `key` names the sport league, so the
 * same setup under two leagues is two tiles.
 */
function toTiles(key: string, templates: readonly ContestConfigTemplateDto[]): ContestTypeTile[] {
  return groupBy(templates, (template) => template.contestType)
    .map((group) => {
      const [featured, ...variations] = group as [ContestConfigTemplateDto, ...ContestConfigTemplateDto[]];
      return { key: `${key}/${featured.contestType}`, contestType: featured.contestType, featured, variations };
    });
}

/** How many contest types sport league sections list together: the number beside a sport on Contest types. */
export function contestTypeCount(leagues: readonly Pick<ContestCatalogLeague, 'tiles'>[]) {
  return leagues.reduce((count, league) => count + league.tiles.length, 0);
}

/**
 * Each sport with an active sport league, as its first such league carries it (its URL segment and
 * name). The API lists sport leagues by sport in the sports' display order (#3140), the NFL's sport
 * first, so the sports keep it: the order both catalogs list sports in.
 */
function sportsInDisplayOrder(sportLeagues: readonly SportLeagueDto[]): SportLeagueDto[] {
  const bySport = new Map<Sport, SportLeagueDto>();
  for (const sportLeague of sportLeagues) {
    if (sportLeague.isActive && !bySport.has(sportLeague.sport)) {
      bySport.set(sportLeague.sport, sportLeague);
    }
  }
  return [...bySport.values()];
}

/**
 * The league contest types page's catalog (#1716): each sport in the sports' display order, a section
 * for each of its active sport leagues in display order, listing every contest type a contest in
 * that league can be created from: its own templates, one tile per format.
 * A contest is always created in a sport league,
 * so there is no section for every event. A sport league with none is left out, as is a sport
 * with no sport league.
 */
export function buildLeagueContestCatalog(
  templates: readonly ContestConfigTemplateDto[],
  sportLeagues: readonly SportLeagueDto[],
): ContestCatalogSport<ContestCatalogLeague>[] {
  return sportsInDisplayOrder(sportLeagues).flatMap(({ sport, sportUrlSegment: urlSegment, sportName: name }) => {
    const groups = activeSportLeaguesOf(sport, sportLeagues)
      .map((sportLeague) => ({
        sportLeagueId: sportLeague.id,
        name: sportLeague.name,
        urlSegment: sportLeague.urlSegment,
        tiles: toTiles(sportLeague.id, offeredIn(sportLeague, templates)),
      }))
      .filter((league) => league.tiles.length > 0);
    return groups.length ? [{ sport, urlSegment, name, groups }] : [];
  });
}

/**
 * A sport league on the public How to Play page: the formats its own templates offer, with its name
 * (what the page calls it beside other sports' leagues) and stored URL segment
 * (`?sport=basketball&league=wnba`), as the sport league list gives them.
 */
export type PublicCatalogLeague = Pick<SportLeagueDto, 'name' | 'urlSegment'> & {
  sportLeagueId: string;
  groups: ContestTypeTile[];
};

export interface PublicCatalogSport extends ContestCatalogSport<ContestTypeTile> {
  leagues: PublicCatalogLeague[];
}

/**
 * One tile per format, in the sport's format order (`contestTypes`, the API's), with no
 * variations. A sport's templates span its leagues, so the tiles follow the sport's format list
 * rather than the order the templates come in. Each tile is led by the first template the API
 * lists for the format: the first offering league's default when it has one (the API lists
 * defaults first within a league, not across a sport's leagues).
 */
function toFormatTiles(
  key: string,
  templates: readonly ContestConfigTemplateDto[],
  contestTypes: readonly ContestType[],
): ContestTypeTile[] {
  return contestTypes.flatMap((contestType) => {
    const featured = templates.find((template) => template.contestType === contestType);
    return featured ? [{ key: `${key}/${contestType}`, contestType, featured, variations: [] }] : [];
  });
}

/** A sport's active sport leagues, in the API's platform order (#3140). */
function activeSportLeaguesOf(sport: Sport, sportLeagues: readonly SportLeagueDto[]) {
  return sportLeagues.filter((sportLeague) => sportLeague.sport === sport && sportLeague.isActive);
}

/** The templates a contest in a sport league can be created from: its own, in the formats it plays. */
function offeredIn(sportLeague: SportLeagueDto, templates: readonly ContestConfigTemplateDto[]) {
  return templates.filter((template) => template.sportLeagueId === sportLeague.id
    && sportLeague.contestTypes.includes(template.contestType));
}

/**
 * The public How to Play page's catalog: each sport in the sports' display order, with its formats,
 * one tile each, led by the format's default of the first sport league to offer it; then each of
 * its active sport leagues in display order, with the formats it offers, its own templates leading
 * its sport's. A sport league that offers none is left out, as is a sport with no templates
 * or with no active sport league: one whose every league is switched off (#1812) gets no chip.
 */
export function buildPublicContestCatalog(
  templates: readonly ContestConfigTemplateDto[],
  sportLeagues: readonly SportLeagueDto[],
  sportContestTypes: readonly SportLeagueListResponse['sports'][number][],
): PublicCatalogSport[] {
  return sportsInDisplayOrder(sportLeagues).flatMap(({ sport, sportUrlSegment: urlSegment, sportName: name }) => {
    // The sport's formats in the API's order: every format any of its active leagues offers (#2020).
    const contestTypes = sportContestTypes.find((offer) => offer.sport === sport)?.contestTypes ?? [];
    const activeLeagues = activeSportLeaguesOf(sport, sportLeagues);
    // A template is its league's sport's (#2010), and a switched-off league's own setups (#1812)
    // shape none of its sport's tiles.
    const activeLeagueIds = new Set(activeLeagues.map((sportLeague) => sportLeague.id));
    const sportTemplates = templates.filter((template) => activeLeagueIds.has(template.sportLeagueId));
    const groups = toFormatTiles(sport, sportTemplates, contestTypes);
    const leagues = activeLeagues
      .map((sportLeague) => ({
        sportLeagueId: sportLeague.id,
        name: sportLeague.name,
        urlSegment: sportLeague.urlSegment,
        groups: toFormatTiles(`${sport}/${sportLeague.id}`, offeredIn(sportLeague, sportTemplates), sportLeague.contestTypes),
      }))
      .filter((league) => league.groups.length > 0);
    return groups.length && activeLeagues.length ? [{ sport, urlSegment, name, groups, leagues }] : [];
  });
}
