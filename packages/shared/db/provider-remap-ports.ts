import type { ProviderSeasonPlace, Sport, SportLeagueProviderMapping } from '../domain';

/** A provider league mapping a re-map reads (#2032): the league's current one, or the one it will switch to. */
export interface RemapProviderMapping extends SportLeagueProviderMapping {
  sportLeagueId: string;
  /** Its Provider row, which the mapping tables and findings name. */
  providerRowId: string;
  /** Its sport league, as a provider read and a Game's local day need it. */
  sportLeague: { name: string; sport: Sport; timeZone: string };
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

/** One of our Games a re-map looks for at the new provider (#2032, M1). */
export interface RemapGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  /** The current provider's id for it, which a finding about it names. */
  currentExternalId: string;
  scheduledDate: Date | null;
  /** Its two teams' ids at the new provider; null when either has none (its mapping finding says so). */
  teamExternalIds: readonly [string, string] | null;
  /** The new provider's id for its event; null when the event has none there yet. */
  eventExternalIdAtTarget: string | null;
}

/** A Season's Games still to re-map, with the new provider's id for the Season. */
export interface RemapSeasonGames {
  sportLeagueSeasonId: string;
  /** Null when the new provider has no id for the Season (its mapping finding says so). */
  providerSeasonIdAtTarget: string | null;
  games: RemapGame[];
}

/** The rows a re-map writes for the new provider: a Game's id there, and its event's. */
export interface RemapGameMappingWrite {
  games: ReadonlyArray<{ sportEventRoundMatchGameId: string; externalId: string }>;
  events: ReadonlyArray<{ sportEventId: string; externalId: string }>;
}

/** An event the current provider has an id for and the new one does not. */
export interface RemapUnmappedEvent {
  sportEventId: string;
  name: string;
  currentExternalId: string;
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
  /**
   * The league's Games `from`'s provider has an id for and `to`'s does not, by Season: a Game a
   * later one replaced is left out. A fixed number of reads, however many Seasons and Games.
   */
  findGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapSeasonGames[]>;
  /** The league's events `from`'s provider has an id for and `to`'s does not. One read. */
  findEventsUnmappedAt(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapUnmappedEvent[]>;
  /** Writes the Games' and events' ids at `to`, in one transaction; a row already there is kept. */
  writeGameMappings(to: RemapProviderMapping, write: RemapGameMappingWrite): Promise<void>;
}
