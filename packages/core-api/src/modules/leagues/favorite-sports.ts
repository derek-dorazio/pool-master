/**
 * A league's favorite sports (#2709, #2722): the one computation of the sports its favorites are
 * in, behind both the sport Create contest opens on (the preferred sport) and the order its
 * pickers list sports and events in. Favorites never restrict anything; they only come first.
 */
import type { Sport } from '@poolmaster/shared/domain';

/** Each favorite's sport once, in the favorites' order (the platform's sport order, then name). */
export function favoriteSportsOf(favorites: readonly { sport: Sport }[]): Sport[] {
  return [...new Set(favorites.map((favorite) => favorite.sport))];
}

/** Every sport in the order a league's pickers list them: its favorites' sports first, then the rest in display order. */
export function sportsInPickerOrder(favorites: readonly { sport: Sport }[], sportsInDisplayOrder: readonly Sport[]): Sport[] {
  const first = favoriteSportsOf(favorites);
  return [...first, ...sportsInDisplayOrder.filter((sport) => !first.includes(sport))];
}

/** The items of the league's favorite sport leagues first, then the rest, each group in the order given. */
export function favoritesFirst<Item>(
  items: readonly Item[],
  sportLeagueOf: (item: Item) => string | undefined,
  favoriteSportLeagueIds: ReadonlySet<string>,
): Item[] {
  const isFavorite = (item: Item) => {
    const sportLeagueId = sportLeagueOf(item);
    return sportLeagueId !== undefined && favoriteSportLeagueIds.has(sportLeagueId);
  };
  return [...items.filter(isFavorite), ...items.filter((item) => !isFavorite(item))];
}
