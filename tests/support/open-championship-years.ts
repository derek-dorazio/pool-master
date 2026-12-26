import type { ChampionshipYearFrozenRead } from '../../packages/core-api/src/modules/championship/year-open';
import type { ChampionshipYearRepository } from '@poolmaster/shared/db';
import type { SquadServiceDeps } from '../../packages/core-api/src/modules/squads/service';

/** The two reads of a frozen year: one place, and a page of them together. */
type FrozenYearReads = ChampionshipYearFrozenRead & Pick<ChampionshipYearRepository, 'findFrozenPlaces'>;

/** Every championship year still open, for a test about something else than the year's end (#4017). */
export const OPEN_CHAMPIONSHIP_YEARS: FrozenYearReads = {
  isFrozen: async () => false,
  findFrozenPlaces: async () => ({ sportEventIds: new Set(), seasonSlotIds: new Set(), sportLeagueSeasonIds: new Set() }),
};

/** Every championship year closing or settled: a write that asks refuses, or leaves the year's rows (#4017). */
export const FROZEN_CHAMPIONSHIP_YEARS: FrozenYearReads = {
  isFrozen: async () => true,
  findFrozenPlaces: async (places) => ({ sportEventIds: new Set(places.sportEventIds), seasonSlotIds: new Set(places.seasonSlotIds), sportLeagueSeasonIds: new Set(places.sportLeagueSeasonIds) }),
};

/** No closed championship year names the squad, for a test about another reason to keep or delete it. */
export const NO_CLOSED_YEARS: SquadServiceDeps['closedYears'] = { countSavedHistoryOfSquad: async () => 0 };
