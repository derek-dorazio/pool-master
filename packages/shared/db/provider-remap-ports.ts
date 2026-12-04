import type { ProviderSeasonPlace, SportLeagueProviderMapping } from '../domain';

/** A provider league mapping a re-map reads (#2032): the league's current one, or the one it will switch to. */
export interface RemapProviderMapping extends SportLeagueProviderMapping {
  sportLeagueId: string;
  /** Its Provider row, which the mapping tables and findings name. */
  providerRowId: string;
}

/**
 * A value the current provider league maps that the target one does not (#2032): data the
 * migration adding the target provider supplies. `providerValue` is the current provider's own
 * value; `name` says what it is (the position, conference, Season, team...).
 */
export interface RemapMissingMapping {
  /** Null for a slot the current provider places by season type and place instead. */
  providerValue: string | null;
  providerSeasonPlace: ProviderSeasonPlace | null;
  name: string;
  /** The team's own row, for a team the target provider has no id for. */
  participantId: string | null;
}

/** The provider-keyed rows a provider switch re-maps (#2032, slice 28). */
export interface ProviderRemapRepository {
  /** A sport league's provider league mapping, with its provider; null when the league has none by that id. */
  findMapping(sportLeagueId: string, mappingId: string): Promise<RemapProviderMapping | null>;
  /**
   * Each data value the `from` mapping has and the `to` mapping lacks: position, conference and
   * division codes, Season ids, slot and seed group values, scored formats, session types, and
   * the teams `from`'s provider has an id for and `to`'s does not. A fixed number of reads.
   */
  findMissingDataMappings(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapMissingMapping[]>;
}
