/**
 * Which of a list's events, Season slots and Seasons are in a championship year that takes no
 * change any more (#4017), asked of the two owners of those rows together (#3998).
 * Don't use for: one place, before a write to it (`requireYearOpen`).
 */
import type { ChampionshipEventReader, ChampionshipSeasonReader, ChampionshipYearPlaces, FrozenChampionshipYearPlaces } from '@poolmaster/shared/db';

export interface FrozenPlacesDeps {
  seasons: Pick<ChampionshipSeasonReader, 'findFrozen'>;
  events: Pick<ChampionshipEventReader, 'findFrozen'>;
}

export class FrozenPlaces {
  constructor(private readonly deps: FrozenPlacesDeps) {}

  /** The frozen ones of the places, by id: the actions a list of admin overrides offers. One read of each kind asked, however many rows. */
  async findFrozenPlaces({ sportEventIds, seasonSlotIds, sportLeagueSeasonIds }: ChampionshipYearPlaces): Promise<FrozenChampionshipYearPlaces> {
    const [events, seasons] = await Promise.all([
      this.deps.events.findFrozen(sportEventIds),
      this.deps.seasons.findFrozen({ seasonSlotIds, sportLeagueSeasonIds }),
    ]);
    return { sportEventIds: events, ...seasons };
  }
}
