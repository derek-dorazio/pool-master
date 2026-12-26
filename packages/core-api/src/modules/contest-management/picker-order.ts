/**
 * The order a league's Create contest picker lists events in (#2722): its favorite sport leagues'
 * first (`favorite-sports`), read through the favorites' owner. The web shows the order it is
 * given and sorts nothing. The sports' order is the favorites read's (#3953).
 */
import type { LeagueFavoriteSportLeagueRepository } from '@poolmaster/shared/db';
import { favoritesFirst } from '../leagues/favorite-sports';

export interface LeaguePickerOrder {
  /** The league's favorite sport leagues, whose events come first. */
  favoriteSportLeagueIds: ReadonlySet<string>;
  /** The listing's events with the favorite sport leagues' events first, each by its offerings' sport league. */
  eventsInPickerOrder<Event extends { sportEventId: string }>(listing: PickerListing<Event>): Event[];
}

/** An offerings listing: each offering's event and sport league, and the events to order. */
interface PickerListing<Event extends { sportEventId: string }> {
  offerings: readonly { sportEventId: string; sportLeagueId: string }[];
  events: readonly Event[];
}

/** The picker order for a league whose favorites are known. */
function pickerOrderOf(favoriteSportLeagueIds: ReadonlySet<string>): LeaguePickerOrder {
  return {
    favoriteSportLeagueIds,
    eventsInPickerOrder: ({ offerings, events }) => {
      const sportLeagueOfEvent = new Map(offerings.map((offering) => [offering.sportEventId, offering.sportLeagueId]));
      return favoritesFirst(events, (event) => sportLeagueOfEvent.get(event.sportEventId), favoriteSportLeagueIds);
    },
  };
}

export interface LeaguePickerOrderReaderDeps {
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague'>;
}

export class LeaguePickerOrderReader {
  constructor(private readonly deps: LeaguePickerOrderReaderDeps) {}

  /** One read: the league's favorites. */
  async read(leagueId: string): Promise<LeaguePickerOrder> {
    const favorites = await this.deps.favorites.findByLeague(leagueId);
    return pickerOrderOf(new Set(favorites.map((favorite) => favorite.sportLeagueId)));
  }
}
