import type { ProviderCode, ProviderPlace } from '../domain';
import type { RosterPositionCode } from './roster-ports';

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
 * division and seed group. The one writer of these tables outside migrations, and of a slot's
 * name patterns, which a root admin adds (#2011). The ids a provider reads a league's Seasons, events,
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
  /**
   * What each of a provider's position codes for a league means (#3602), at its provider mapping:
   * one of the league's positions, or the feed's own spelling of none. One read.
   * Called by: `LeagueRosterSync`.
   */
  findPositionCodes(sportLeagueProviderMappingId: string): Promise<RosterPositionCode[]>;
  /**
   * The league's conference and division codes at a provider (#2052), in two reads: what a sync places
   * a team by. Called by: the Season team writer (`writeSeasonTeams`).
   * Don't use for: the conferences themselves (`BracketSeatRepository.findConferences`).
   */
  findConferenceCodes(sportLeagueId: string, providerCode: ProviderCode): Promise<ConferenceCodeRows>;
  /**
   * The seed group each of a provider mapping's group values names (10h.3a, the feed's "A" to
   * GROUP_A), with its competition: a value another competition of the league maps is that
   * competition's (#3398). One read. Called by: `SeasonSlotSeatsReader`.
   * Don't use for: the groups themselves (`BracketSeatRepository`).
   */
  findSeedGroupValues(sportLeagueProviderMappingId: string): Promise<SeedGroupValueRow[]>;
  /**
   * The names a provider mapping places a league's tournaments on its slot definitions by (#2011):
   * each NAME_PATTERN row, in the pattern's order. One read. Called by: `ProviderSyncFindingService`.
   * Don't use for: what the definitions are called (`SlotDefinitionReader.findNames`), or a slot's
   * other mapping rows.
   */
  findSlotNamePatterns(sportLeagueProviderMappingId: string): Promise<SlotNamePatternRow[]>;
  /**
   * Adds a name pattern to a slot definition at a provider mapping; TAKEN when the mapping already has
   * that pattern on any slot. Called by: `ProviderSyncFindingService`, linking a tournament to a slot.
   * Don't use for: the rows a migration states (`addMissing`).
   */
  addSlotNamePattern(input: { sportLeagueId: string; sportLeagueProviderMappingId: string; slotDefinitionId: string; pattern: string }): Promise<'ADDED' | 'TAKEN'>;
}

/** One name a provider mapping places tournaments on a slot definition by. */
export interface SlotNamePatternRow {
  slotDefinitionId: string;
  pattern: string;
}

/** A provider's code for a conference or division, on the league provider mapping that names it. */
export interface ConferenceCode {
  providerCode: string;
  sportLeagueProviderMappingId: string;
}

/** A league's conference and division codes at one provider, each naming its conference or division. */
export interface ConferenceCodeRows {
  conferences: Array<ConferenceCode & { conferenceId: string }>;
  divisions: Array<ConferenceCode & { divisionId: string }>;
}

/** One group value of a provider mapping, the seed group it names and that group's competition. */
export interface SeedGroupValueRow {
  providerValue: string;
  seedGroupId: string;
  sportLeagueCompetitionId: string;
}
