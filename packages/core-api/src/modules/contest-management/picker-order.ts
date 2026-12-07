/**
 * The order a league's Create contest pickers list sports and events in (#2722): its favorite
 * sport leagues first (`favorite-sports`), read through the favorites' owner. The web shows the
 * order it is given and sorts nothing.
 */
import type { LeagueFavoriteSportLeagueRepository, SportRepository } from '@poolmaster/shared/db';
import type { Sport } from '@poolmaster/shared/domain';
import { sportsInPickerOrder } from '../leagues/favorite-sports';

export interface LeaguePickerOrder {
  /** The league's favorite sport leagues, whose events come first. */
  favoriteSportLeagueIds: ReadonlySet<string>;
  /** Every sport, the favorites' sports first, then the rest in display order. */
  sports: Sport[];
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
    return {
      favoriteSportLeagueIds: new Set(favorites.map((favorite) => favorite.sportLeagueId)),
      sports: sportsInPickerOrder(favorites, sports.map((sport) => sport.sport)),
    };
  }
}
