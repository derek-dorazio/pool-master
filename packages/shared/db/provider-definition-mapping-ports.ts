import type { ProviderCode, ProviderPlace, ProviderSeasonPlace, ProviderSeasonType, SlotNamePattern, SlotProviderMatchType } from '../domain';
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

/** One provider value of a league's definition, at the mapping it is under. */
export interface ProviderDefinitionValue {
  sportLeagueProviderMappingId: string;
  providerValue: string;
  /** The position, conference, division or seed group it names. */
  definitionId: string;
}

/** Every value two of a league's mappings name its definitions by (`ProviderDefinitionMappingRepository.findValuesAt`). */
export interface ProviderDefinitionValues {
  positions: readonly ProviderDefinitionValue[];
  conferences: readonly ProviderDefinitionValue[];
  divisions: readonly ProviderDefinitionValue[];
  seedGroups: readonly ProviderDefinitionValue[];
  /** A slot is placed by a value, or by a season type and place there. */
  slots: ReadonlyArray<Omit<ProviderDefinitionValue, 'providerValue'> & { providerValue: string | null; providerSeasonPlace: ProviderSeasonPlace | null }>;
}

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
   * What the provider's values name of the league's positions, conferences, divisions, slots and
   * seed groups, at each of its two mappings: a fixed five reads. A position code is one that names
   * a position; a feed's spelling of no position has nothing to carry over.
   * Called by: `ProviderRemapRows`, for what the league's next provider lacks.
   * Don't use for: a sync's reading of one mapping (`findPositionCodes`, `findSlotPlacements`).
   */
  findValuesAt(sportLeagueId: string, mappingIds: readonly [string, string]): Promise<ProviderDefinitionValues>;
  /**
   * What each of a provider's position codes for a league means (#3602), at its provider mapping:
   * one of the league's positions, or the feed's own spelling of none. One read.
   * Called by: `LeagueRosterSync`.
   */
  findPositionCodes(sportLeagueProviderMappingId: string): Promise<RosterPositionCode[]>;
  /**
   * Whether the league's mapping to this provider league names one of its positions by a code, so its
   * roster can sync from there (`syncKindsOffered`, #3288); a code stating no position does not count.
   * No while there is no mapping. One read.
   * Called by: `SportLeagueService.selectSyncProviders`.
   * Don't use for: the codes themselves (`findPositionCodes`).
   */
  namesPosition(sportLeagueId: string, providerLeagueId: string): Promise<boolean>;
  /**
   * The sport leagues whose roster sync runs (#2025, #3478): the mapping it reads names one of
   * its positions by a code; a code stating no position does not count (#4175). One read. Called by: `SportLeagueOverviewReader`.
   * Don't use for: whether a provider league could give one league its roster (`namesPosition`).
   */
  findLeaguesSyncingRoster(): Promise<Set<string>>;
  /**
   * The sport leagues of these provider mappings that name one of their positions by a code, so a
   * roster can sync from there (#2025); a code stating no position does not count (#4175). One read;
   * none for no mappings.
   * Called by: `SyncDueWorkReader`, for the rosters the sync tick queues; `SportLeaguePageReader`, for
   * whether the League page's Syncs card shows a roster sync.
   * Don't use for: every league whose roster sync runs (`findLeaguesSyncingRoster`).
   */
  findLeaguesNamingPositions(sportLeagueProviderMappingIds: readonly string[]): Promise<Set<string>>;
  /**
   * Every provider's value for each slot definition of the league (#2002), in no order. One read.
   * Called by: `SportLeaguePageReader`, for the structure page.
   * Don't use for: what one provider places a slot by (`findSlotPlacements`).
   */
  findSlotValuesOfLeague(sportLeagueId: string): Promise<LeagueSlotValue[]>;
  /**
   * Every provider's code for each position of the league (#2001), in no order. One read.
   * Called by: `SportLeaguePageReader`, for the positions page.
   * Don't use for: a feed's codes at its own mapping (`findPositionCodes`).
   */
  findPositionCodesOfLeague(sportLeagueId: string): Promise<LeaguePositionCode[]>;
  /**
   * Every provider's code for each conference and division of the league (#2052), in no order. Two reads.
   * Called by: `SportLeaguePageReader`, for the conferences page.
   * Don't use for: one provider's codes (`findConferenceCodes`).
   */
  findConferenceCodesOfLeague(sportLeagueId: string): Promise<ConferenceCodeRows>;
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
   * How a provider mapping places each of a league's slot definitions, by the definition's id: the
   * place its feed names it by (#2442), or by a date window, by confirmed games (#2349) or by the
   * calendar week (#2142). A definition it places by name alone, or not at all, is not in the answer.
   * One read. Called by: `SyncSlotsReader`, placing the feed's games in the Season's slots.
   * Don't use for: the names it places by (`findSlotNamePatterns`).
   */
  findSlotPlacements(sportLeagueProviderMappingId: string): Promise<ReadonlyMap<string, SlotPlacement>>;
  /**
   * The season types a league provider mapping's slots are placed by (#2442), each once, in the order
   * a season plays them: the only ones its games are asked for by. One read.
   * Called by: `ProviderSeasonScheduleReader`, asking the provider for a Season's slate.
   * Don't use for: where each slot is placed (`findSlotPlacements`).
   */
  findSeasonTypes(sportLeagueProviderMappingId: string): Promise<ProviderSeasonType[]>;
  /**
   * The slot definitions a provider mapping places by the calendar week their number names (#2142).
   * One read. Called by: `RatingFactsReader`, for the weeks a rating window still waits for.
   * Don't use for: how a sync places every slot of a league (`findSlotPlacements`).
   */
  findPlacedByCalendarWeek(sportLeagueProviderMappingId: string): Promise<string[]>;
  /**
   * Which of these slot definitions a provider mapping places by a date window (#2012), the window a
   * root admin sets. One read; none for no definitions. Called by: `SeasonSlotWindowService`.
   * Don't use for: how a sync places every slot of a league (`findSlotPlacements`).
   */
  findPlacedByWindow(sportLeagueProviderMappingId: string, slotDefinitionIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * Whether the mapping each league's events sync reads (#3288) places these slot definitions by a
   * date window or by confirmed games, by the definition's id; one placed neither way, or whose
   * league is not synced, is left out. One read however many leagues; none for no definitions.
   * Called by: `UpcomingStartsReader`, for what a root admin sets on each slot it lists;
   * `SportLeaguePageReader`, for the same on the League page's Seasons.
   * Don't use for: a mapping already known (`findPlacedByWindow`, `findSlotPlacements`).
   */
  findEventsPlacements(slotDefinitionIds: readonly string[]): Promise<ReadonlyMap<string, Pick<SlotPlacement, 'byWindow' | 'byConfirmedGames'>>>;
  /**
   * Whether a provider mapping places the slot definition by the games a root admin confirms
   * (#2349). One read. Called by: `SeasonSlotGamesService`.
   * Don't use for: how a sync places every slot of a league (`findSlotPlacements`).
   */
  isPlacedByConfirmedGames(sportLeagueProviderMappingId: string, slotDefinitionId: string): Promise<boolean>;
  /**
   * Which of these slot definitions a provider, by its code, places by the games a root admin
   * confirms (#2154, #2349), at any mapping to it. One read; none for no definitions.
   * Called by: the events owner, for an event's field sync.
   * Don't use for: one mapping's placements (`findSlotPlacements`), or one definition (`isPlacedByConfirmedGames`).
   */
  findPlacedByConfirmedGames(slotDefinitionIds: readonly string[], providerCode: ProviderCode): Promise<ReadonlySet<string>>;
  /**
   * The names a provider mapping places a league's tournaments on its slot definitions by (#2011):
   * each NAME_PATTERN row, in the pattern's order. One read. Called by: `ProviderSyncFindingService` and
   * the events sync (`SportEventService`).
   * Don't use for: what the definitions are called (`SlotDefinitionReader.findNames`), or a slot's
   * other mapping rows.
   */
  findSlotNamePatterns(sportLeagueProviderMappingId: string): Promise<SlotNamePattern[]>;
  /**
   * Adds a name pattern to a slot definition at a provider mapping; TAKEN when the mapping already has
   * that pattern on any slot. Called by: `ProviderSyncFindingService`, linking a tournament to a slot.
   * Don't use for: the rows a migration states (`addMissing`).
   */
  addSlotNamePattern(input: { sportLeagueId: string; sportLeagueProviderMappingId: string; slotDefinitionId: string; pattern: string }): Promise<'ADDED' | 'TAKEN'>;
}

/** How a provider mapping places the games of one slot definition: it has one row for it other than names. */
export interface SlotPlacement {
  /** The place the feed names it by; null for one placed another way. */
  place: ProviderPlace | null;
  /** By the date window a root admin sets on the Season slot. */
  byWindow: boolean;
  /** By the games a root admin confirmed on the Season slot. */
  byConfirmedGames: boolean;
  /** By the week of the calendar its definition's number names. */
  byCalendarWeek: boolean;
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

/** A provider's code for a position of a league. */
export interface LeaguePositionCode extends ConferenceCode {
  positionId: string;
}

/** A provider's value for a slot definition of a league. */
export interface LeagueSlotValue {
  id: string;
  slotDefinitionId: string;
  sportLeagueProviderMappingId: string;
  matchType: SlotProviderMatchType;
  providerValue: string | null;
  /** A SEASON_PLACE mapping's typed season type and place (#2442). */
  providerSeasonPlace: ProviderSeasonPlace | null;
}

/** One group value of a provider mapping, the seed group it names and that group's competition. */
export interface SeedGroupValueRow {
  providerValue: string;
  seedGroupId: string;
  sportLeagueCompetitionId: string;
}
