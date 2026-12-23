import type { ParticipantType, ProviderCode, ProviderPlace } from '../domain';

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
  /**
   * The league's events that its events provider names by an id of their own, by id: at a provider
   * naming our keys such an event is read by its own id. A Season slate's events have none, and are
   * read by their Season's id there (#2338). Real events only (#3290): a test event takes its ids
   * from the load of its document alone, and one made by hand holds none, so no sync feeds it.
   */
  sportEventIds: readonly string[];
  /**
   * The league's participants, each with the providers (Provider row ids) it holds an id at
   * already (#3288 slice c3): one a provider made from its own document keeps that id there.
   */
  participants: readonly { id: string; participantType: ParticipantType; heldAtProviderIds: readonly string[] }[];
  /** The league's Games not moved to another (#3288 slice c3), by id: of real events only, as `sportEventIds` (#3290). */
  gameIds: readonly string[];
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
  /** An event and the id the provider reads it by (#3288 slice c). */
  events: readonly { sportEventId: string; externalId: string }[];
  /**
   * A participant and the id the provider reads it by (#3288 slice c3), written only at a provider
   * it holds no id at yet (`heldAtProviderIds`).
   */
  participants: readonly { participantId: string; participantType: ParticipantType; externalId: string; heldAtProviderIds: readonly string[] }[];
  /** A Game and the id the provider reads it by (#3288 slice c3). */
  games: readonly { gameId: string; externalId: string }[];
  /**
   * A Season and the id the provider reads it by (#3288 slice c3), written only where the Season has
   * no id at that mapping yet: an id a root admin gave it there stays.
   */
  seasons: readonly { sportLeagueSeasonId: string; providerSeasonId: string }[];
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
 * division and seed group, and its events' ids at a provider naming our keys (#3288). The one writer
 * of the definition tables outside migrations, except a slot's name patterns (`SlotNamePatternRepository`).
 * An event's provider ids have two other writers: the event's create (`SportEventRepository.createMany`)
 * and a provider switch's re-map (`ProviderRemapRepository.writeGameMappings`).
 */
export interface ProviderDefinitionMappingRepository {
  /**
   * The league's definitions of each kind with the mapping it syncs from; null for no such league.
   *
   * Cases:
   * - league-syncing: a league that syncs from a provider mapping, answered with its provider's name and whether it names our keys
   * - league-split: a league whose syncs read mappings of two providers, answered with each once
   * - league-not-syncing: a league with no selected provider mapping
   * - league-unknown: no such league
   */
  findDefinitions(sportLeagueId: string): Promise<LeagueMappingDefinitions | null>;
  /**
   * Adds the rows that are missing at each of the league's provider mappings named (every one whose
   * provider names our keys, #3288), one statement a kind for all of them, and answers how many of each
   * kind it added in all. The tables' unique keys decide what is missing: a row whose value the mapping
   * already holds (for a seed group, within its competition, so two competitions sharing a group
   * code each gain their own row, #3386), or (for a seed group only) whose definition already has
   * its row there, is left as it is and not counted. A Season, an event, a participant and a Game
   * each hold one id per provider (mapping), so one already held there is left as it is. A slot's rows are keyed by the value alone, so a slot definition that
   * already has another row (a name pattern, say) still gains this one: a slot is matched by any
   * of its rows. An event holds one id per provider, so an event the provider already has an id for
   * (its own, from its own load) keeps it and is not counted. Writing the same rows again adds none.
   */
  addMissing(sportLeagueId: string, targets: readonly ProviderDefinitionMappingTarget[], rows: ProviderDefinitionMappingRows): Promise<ProviderDefinitionMappingCounts>;
}
