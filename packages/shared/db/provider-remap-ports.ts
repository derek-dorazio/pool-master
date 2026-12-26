import type { BackgroundJobStatus, EventWeekName, RemapKickoffAgreement, ProviderSeasonPlace, ProviderSyncFindingReason, Sport, SportLeagueFeedMapping, StartWithPrecision } from '../domain';

/**
 * A provider league mapping a re-map reads (#2032): the league's current one, or the one it will
 * switch to, with the provider league and provider rows its reads of the provider work for (#3383).
 */
export interface RemapProviderMapping extends SportLeagueFeedMapping {
  sportLeagueId: string;
  /** Its sport league, as a provider read and a Game's local day need it. */
  sportLeague: { name: string; sport: Sport; timeZone: string };
}

/**
 * A value the current provider league maps that the target one does not (#2032): data the
 * migration adding the target provider supplies. `providerValue` is the current provider's own
 * value; `reason` says what kind of data it is (a position, conference, Season, team...).
 */
export interface RemapMissingMapping {
  /** Null for a slot the current provider places by season type and place instead. */
  providerValue: string | null;
  providerSeasonPlace: ProviderSeasonPlace | null;
  reason: ProviderSyncFindingReason;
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
  /** Its Season: the re-map's part that writes it (#3005). */
  sportLeagueSeasonId: string;
  /** Its shown name (#2314, `eventNameOf`): its stored name, or a week event's parts. */
  name: string | null;
  weekName: EventWeekName | null;
  currentExternalId: string;
}

/** One of our players a re-map looks for on the new provider's roster (#2032, M2). */
export interface RemapPlayer {
  participantId: string;
  name: string;
  /** The current provider's id for him: what the new provider's cross-reference id must state. */
  currentExternalId: string;
  /** His current Season team's id at the new provider; null with no team, or none there. */
  teamExternalIdAtTarget: string | null;
  /** Whether he is in the field of an event an open or live contest counts (so in any pick of one). */
  inOpenContest: boolean;
}

/** The league's players still to re-map, and what the new provider's roster is read for. */
export interface RemapPlayers {
  /** The new provider's id for the league's current Season; null with no current Season or none there. */
  providerSeasonIdAtTarget: string | null;
  players: RemapPlayer[];
  /** The new provider's player ids already mapped to one of the league's players. */
  externalIdsMappedAtTarget: string[];
}

/** A game a root admin confirmed on a Season slot for the current provider league (#2032, M3). */
export interface RemapConfirmedSlotGame {
  seasonSlotId: string;
  /** The slot's Season: the re-map's part that writes it (#3005). */
  sportLeagueSeasonId: string;
  /** The current provider's id for the game. */
  currentExternalId: string;
  /**
   * The new provider's id for the same game: the id the re-map's Game match wrote for our Game the
   * current id names; null when there is no such Game, or it is not matched.
   */
  externalIdAtTarget: string | null;
}

/** A league's newest re-map onto a provider league, as a provider change reads it (#2032, #3288). */
export interface LatestRemap {
  status: BackgroundJobStatus;
  /** Empty unless it SUCCEEDED. */
  kickoffOverrides: readonly RemapKickoffAgreement[];
}

/** A standing kickoff override a re-map compares with the new feed (#3288). */
export interface RemapKickoffOverride {
  adminOverrideId: string;
  /** The Game's event, whose lock a re-map's write takes before it reads the override (#3005). */
  sportEventId: string;
  /** The event's Season: the re-map's part that compares it (#3005). */
  sportLeagueSeasonId: string;
  /** The Game's kickoff as stored (`gameKickoffWithPrecisionOf`: Game 1's is its match's); null when unknown. */
  kickoff: StartWithPrecision | null;
  /** The Game's id at the new provider; null while it has none there. */
  externalIdAtTarget: string | null;
  /** Its Season's id at the new provider; null while it has none there. */
  providerSeasonIdAtTarget: string | null;
}

/** The provider-keyed rows a provider switch re-maps (#2032, slice 28). */
export interface ProviderRemapRepository {
  /**
   * A sport league's provider league mapping, with its provider; null when the league has none by that id.
   * Don't use for: the mapping to a known provider league (`findMappingOfProviderLeague`).
   */
  findMapping(sportLeagueId: string, mappingId: string): Promise<RemapProviderMapping | null>;
  /**
   * A sport league's mapping to a provider league; null when it has none to that one.
   * Don't use for: a mapping known by its id (`findMapping`).
   */
  findMappingOfProviderLeague(sportLeagueId: string, providerLeagueId: string): Promise<RemapProviderMapping | null>;
  /**
   * The league's newest re-map onto its mapping to the provider league (#2032): its status, which a
   * switch waits on, and once it SUCCEEDED what it found of each standing kickoff override (#3288),
   * read back from its answer; null when none was queued, or the league is not mapped to it.
   */
  findLatestRemap(sportLeagueId: string, providerLeagueId: string): Promise<LatestRemap | null>;
  /**
   * The ids of the league's Seasons, in id order: what a re-map asks its reads about, a part per
   * Season it finds something in (#3005). One read.
   */
  findSeasonIds(sportLeagueId: string): Promise<string[]>;
  /**
   * The standing kickoff overrides on Games of the league's Seasons named, each with the kickoff
   * it holds, the Game's id at `to` and its Season's id there (#3288): what a re-map compares with
   * the new feed. Oldest first.
   */
  findKickoffOverridesAt(to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapKickoffOverride[]>;
  /**
   * Each data value the `from` mapping has and the `to` mapping lacks: position, conference and
   * division codes, Season ids, slot and seed group values, scored formats, session types, and
   * the teams `from`'s provider has an id for and `to`'s does not. A fixed number of reads.
   */
  findMissingDataMappings(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapMissingMapping[]>;
  /**
   * The Games of the league's Seasons named that `from`'s provider has an id for and `to`'s does
   * not, by Season: a Game a later one replaced is left out, and so is a Season with none. A fixed
   * number of reads, however many Seasons and Games.
   */
  findGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapSeasonGames[]>;
  /** The events of the league's Seasons named that `from`'s provider has an id for and `to`'s does not. One read. */
  findEventsUnmappedAt(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapUnmappedEvent[]>;
  /**
   * The league's players `from`'s provider has an id for and `to`'s does not, each with his
   * current Season team's id at `to` and whether an open or live contest counts him. A fixed
   * number of reads.
   */
  findPlayersToRemap(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapPlayers>;
  /** Writes the players' ids at `to` in one statement; a row already there is kept. */
  writePlayerMappings(to: RemapProviderMapping, players: ReadonlyArray<{ participantId: string; externalId: string }>): Promise<void>;
  /**
   * The games root admins confirmed on the slots of the league's Seasons named for `from` that `to`
   * has no confirmed row for yet. Read after the Games are re-mapped. Within one provider a game
   * keeps its id. A fixed number of reads.
   */
  findConfirmedSlotGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapConfirmedSlotGame[]>;
  /** Confirms the games on their slots for `to`, as the system, in one statement; a row already there is kept. */
  writeConfirmedSlotGames(to: RemapProviderMapping, games: ReadonlyArray<{ seasonSlotId: string; externalId: string }>): Promise<void>;
  /** Writes the Games' and events' ids at `to`, in one transaction; a row already there is kept. */
  writeGameMappings(to: RemapProviderMapping, write: RemapGameMappingWrite): Promise<void>;
}
