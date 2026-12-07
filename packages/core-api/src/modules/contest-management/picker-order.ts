/**
 * The order a league's Create contest pickers list sports and events in (#2722): its favorite
 * sport leagues first (`favorite-sports`), read through the favorites' owner. The web shows the
 * order it is given and sorts nothing.
 */
import type { LeagueFavoriteSportLeagueRepository, SportRepository } from '@poolmaster/shared/db';
import type { Sport } from '@poolmaster/shared/domain';
import { favoritesFirst, sportsInPickerOrder } from '../leagues/favorite-sports';

export interface LeaguePickerOrder {
  /** The league's favorite sport leagues, whose events come first. */
  favoriteSportLeagueIds: ReadonlySet<string>;
  /** Every sport, the favorites' sports first, then the rest in display order. */
  sports: Sport[];
  /** The listing's events with the favorite sport leagues' events first, each by its offerings' sport league. */
  eventsInPickerOrder<Event extends { sportEventId: string }>(listing: PickerListing<Event>): Event[];
}

/** An offerings listing: each offering's event and sport league, and the events to order. */
interface PickerListing<Event extends { sportEventId: string }> {
  offerings: readonly { sportEventId: string; sportLeagueId: string }[];
  events: readonly Event[];
}

/** The picker order for a league whose favorites and sports are known. */
function pickerOrderOf(favoriteSportLeagueIds: ReadonlySet<string>, sports: Sport[]): LeaguePickerOrder {
  return {
    favoriteSportLeagueIds,
    sports,
    eventsInPickerOrder: ({ offerings, events }) => {
      const sportLeagueOfEvent = new Map(offerings.map((offering) => [offering.sportEventId, offering.sportLeagueId]));
      return favoritesFirst(events, (event) => sportLeagueOfEvent.get(event.sportEventId), favoriteSportLeagueIds);
    },
  };
}

export interface LeaguePickerOrderReaderDeps {
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeague'>;
  sports: Pick<SportRepository, 'findAll'>;
}

export class LeaguePickerOrderReader {
  constructor(private readonly deps: LeaguePickerOrderReaderDeps) {}

  /** Two reads: the league's favorites and the sports in display order. */
  async read(leagueId: string): Promise<LeaguePickerOrder> {
    const [favorites, sports] = await Promise.all([this.deps.favorites.findByLeague(leagueId), this.deps.sports.findAll()]);
    return pickerOrderOf(
      new Set(favorites.map((favorite) => favorite.sportLeagueId)),
      sportsInPickerOrder(favorites, sports.map((sport) => sport.sport)),
    );
  }
}
