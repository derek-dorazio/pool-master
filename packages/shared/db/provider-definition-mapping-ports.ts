import type { ProviderCode, ProviderPlace } from '../domain';

/** A mapping some sync of a league reads, with its provider. */
export interface LeagueSyncMapping {
  id: string;
  providerLeagueId: string;
  provider: { id: string; code: ProviderCode; name: string; namesOurKeys: boolean };
}

/**
 * A sport league's definitions a provider's values are mapped to (#3282), each with its own key or
 * code, and the provider mapping the league syncs from.
 */
export interface LeagueMappingDefinitions {
  sportLeagueId: string;
  sportLeagueName: string;
  /**
   * Each mapping some sync of the league reads (#3288), once, in the sync kinds' order, with its
   * provider league's provider as its row reads now (joined with the league, never from rows a task
   * holds); empty for a league that syncs from none.
   */
  syncMappings: readonly LeagueSyncMapping[];
  /** The league's Seasons, by id (#3288 slice c3): at a provider naming our keys a Season is read by its own id. */
  seasonIds: readonly string[];
  /** Slot definitions, by key. */
  slots: readonly { id: string; key: string }[];
  /** Positions, by code. */
  positions: readonly { id: string; code: string }[];
  /** Conferences, by code. */
  conferences: readonly { id: string; code: string }[];
  /** Divisions, by their conference's code and then their own. */
  divisions: readonly { id: string; conferenceId: string; code: string }[];
  /** Seed groups, by their competition's code and then their own. */
  seedGroups: readonly { id: string; sportLeagueCompetitionId: string; code: string }[];
}

/**
 * The provider's values to map to a league's definitions, one list per kind of definition. Each
 * value is the provider's own, exactly as its feed or document sends it.
 */
export interface ProviderDefinitionMappingRows {
  /** A slot definition and where the provider puts its games. */
  slots: readonly { slotDefinitionId: string; place: ProviderPlace }[];
  positions: readonly { positionId: string; providerCode: string }[];
  conferences: readonly { conferenceId: string; providerCode: string }[];
  /** A division's code is read with its conference, so the row names both. */
  divisions: readonly { conferenceId: string; divisionId: string; providerCode: string }[];
  seedGroups: readonly { sportLeagueCompetitionId: string; seedGroupId: string; providerValue: string }[];
}

/** A provider mapping rows are written under, and its provider's row (an event's mapping names the provider too). */
export interface ProviderDefinitionMappingTarget {
  sportLeagueProviderMappingId: string;
  providerRowId: string;
  providerCode: ProviderCode;
}

/** How many rows of each kind a write added. */
export type ProviderDefinitionMappingCounts = { readonly [Kind in keyof ProviderDefinitionMappingRows]: number };

/**
 * The provider mapping rows of a league's definitions (#3282): slot, position, conference,
 * division and seed group. The one writer of these tables outside migrations, except a slot's name
 * patterns (`SlotNamePatternRepository`). The ids a provider reads a league's Seasons, events,
 * participants and Games by are their own owners' rows, which each owner's `addMissingProviderIds`
 * writes.
 */
export interface ProviderDefinitionMappingRepository {
  /**
   * Adds the rows that are missing at each of these of the league's provider mappings, one
   * statement a kind for all of them, and answers how many of each kind it added in all. The
   * tables' unique keys decide what is missing: a row whose value the mapping already holds (for a
   * seed group, within its competition, so two competitions sharing a group code each gain their
   * own row, #3386), or (for a seed group only) whose definition already has its row there, is left
   * as it is and not counted. A slot's rows are keyed by the value alone, so a slot definition that
   * already has another row (a name pattern, say) still gains this one: a slot is matched by any of
   * its rows. Writing the same rows again adds none.
   * Called by: `ProviderIdentityMappingService`.
   */
  addMissing(sportLeagueId: string, sportLeagueProviderMappingIds: readonly string[], rows: ProviderDefinitionMappingRows): Promise<ProviderDefinitionMappingCounts>;
}
