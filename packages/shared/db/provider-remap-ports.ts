import type { BackgroundJobStatus, CompetitionFormat, EventWeekName, RemapKickoffAgreement, ProviderSeasonPlace, ProviderSyncFindingReason, Sport, SportLeagueFeedMapping, StartWithPrecision } from '../domain';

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

/** A league's mapping to a provider league as its own row says it; what the provider league holds is the provider data's. */
export interface RemapMappingRow extends Pick<RemapProviderMapping, 'id' | 'sportLeagueId' | 'sportLeague'> {
  providerLeagueId: string;
}

/** What the league's two mappings name of its Seasons, scored formats and sessions, `from`'s rows and `to`'s. */
export interface RemapCatalogValues {
  seasons: ReadonlyArray<{ sportLeagueProviderMappingId: string; providerSeasonId: string; sportLeagueSeasonId: string }>;
  formats: ReadonlyArray<{ sportLeagueProviderMappingId: string; format: CompetitionFormat }>;
  sessionTypes: ReadonlyArray<{ sportLeagueProviderMappingId: string; providerSessionType: string }>;
}

/** A game a root admin confirmed on a Season slot, by a provider's id for it. */
export type RemapConfirmedGameRow = Omit<RemapConfirmedSlotGame, 'externalIdAtTarget'>;

/**
 * What a re-map onto another provider league reads and writes of the sport catalog's rows (#2032,
 * #3994): a league's mappings, and what they name of its Seasons and slots.
 * Called by: `ProviderRemapRows`, which joins them to the other owners'.
 * Don't use for: a sync's own mapping (`SportLeagueSyncReader`).
 */
export interface RemapCatalogRepository {
  /** The league's mapping by that id; null when it has none. Don't use for: the mapping to a known provider league (`findMappingOfProviderLeague`). */
  findMapping(sportLeagueId: string, mappingId: string): Promise<RemapMappingRow | null>;
  /** The league's mapping to a provider league; null when it has none to that one. Don't use for: a mapping known by its id (`findMapping`). */
  findMappingOfProviderLeague(sportLeagueId: string, providerLeagueId: string): Promise<RemapMappingRow | null>;
  /** The id alone of the league's mapping to a provider league; null when it has none. Don't use for: calling the provider (`findMappingOfProviderLeague`). */
  findMappingId(sportLeagueId: string, providerLeagueId: string): Promise<string | null>;
  /** The ids of the league's Seasons, in id order. */
  findSeasonIds(sportLeagueId: string): Promise<string[]>;
  /** The mapping's own id for each of these Seasons it has one for, by the Season's id. One read, none for no Seasons. */
  findProviderSeasonIds(mappingId: string, sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** The Season ids, scored formats and session types the league's two mappings name. A fixed three reads. */
  findValuesAt(sportLeagueId: string, mappingIds: readonly [string, string]): Promise<RemapCatalogValues>;
  /** The games root admins confirmed on the slots of these Seasons for a mapping, by slot, then the game's id there. */
  findConfirmedGames(sportLeagueId: string, mappingId: string, sportLeagueSeasonIds: readonly string[]): Promise<RemapConfirmedGameRow[]>;
  /** Which of these games the mapping has confirmed on some slot of the league. Don't use for: which slot (`findConfirmedGames`). */
  findConfirmedIds(sportLeagueId: string, mappingId: string, externalIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Confirms the games on their slots for the mapping, as the system, in one statement; a row already there is kept. */
  confirmGames(to: { sportLeagueId: string; mappingId: string }, games: ReadonlyArray<{ seasonSlotId: string; externalId: string }>): Promise<void>;
}

/** A Game with an id at the current provider and none at the new one. */
export interface RemapGameRow {
  id: string;
  sportEventId: string;
  sportLeagueSeasonId: string;
  currentExternalId: string;
  /** Its kickoff (`gameKickoffOf`: Game 1's is its match's, #2689). */
  scheduledDate: Date | null;
  /** Its event's id at the new provider; null while it has none there. */
  eventExternalIdAtTarget: string | null;
  /** Who is on each of its sides, in side order; null for an open side. */
  sideParticipantIds: ReadonlyArray<string | null>;
}

/** A Game whose kickoff a root admin holds, with its id at the new provider. */
export type RemapKickoffGameRow = Omit<RemapKickoffOverride, 'adminOverrideId' | 'providerSeasonIdAtTarget'>;

/**
 * What a re-map onto another provider league reads and writes of the events' rows (#2032, #3994):
 * which Games and events lack an id there, and the ids it writes.
 * Called by: `ProviderRemapRows`, which joins them to the other owners'.
 * Don't use for: a feed's own placement of its games (`SportEventRoundMatchRepository`).
 */
export interface RemapEventRepository {
  /** The Games of these Seasons with an id at `from` and none at `to`, by id; a Game a later one replaced is left out. One read. */
  findGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapGameRow[]>;
  /** These Games' events, Seasons, kickoffs and ids at the mapping, by Game id. One read, none for no Games. */
  findKickoffGames(gameIds: readonly string[], mappingId: string): Promise<ReadonlyMap<string, RemapKickoffGameRow>>;
  /** The events of these Seasons `from`'s provider has an id for and `to`'s does not, with their shown names. */
  findEventsUnmappedAt(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapUnmappedEvent[]>;
  /** The id at `toMappingId` of each Game that has one of these ids at `fromMappingId`, by that id; a Game with none there is left out. One read, none for no ids. */
  findIdsAtTarget(fromMappingId: string, toMappingId: string, externalIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Which of the league's players are on the field of an event whose slot an open or live contest counts. One read. */
  findPlayersInOpenContests(sportLeagueId: string, participantIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Writes the Games' and events' ids at `to`, in one transaction; a row already there is kept. */
  writeGameMappings(to: RemapProviderMapping, write: RemapGameMappingWrite): Promise<void>;
}

/** One of the league's players with an id at the current provider and none at the new one. */
export interface RemapPlayerRow extends Pick<RemapPlayer, 'participantId' | 'name' | 'currentExternalId'> {
  /** The Season team he is on in the Season asked about; null when he is on no roster of it. */
  seasonTeamId: string | null;
}

/**
 * What a re-map onto another provider reads of the participants' ids there (#2032, #3994).
 * Called by: `ProviderRemapRows`, which joins them to the other owners'.
 * Don't use for: matching a feed's own ids to participants (`SportLeagueParticipantProviderMappingRepository`).
 */
export interface RemapParticipantReader {
  /** Every id the league's teams have at these providers. One read. */
  findTeamIdsAt(sportLeagueId: string, providerIds: readonly string[]): Promise<Array<{ providerId: string; externalId: string; participantId: string }>>;
  /** The league's players with an id at one provider and none at the other, by participant id, each with his team in the Season; none in no Season. */
  findPlayersNotAt(league: { sportLeagueId: string; sportLeagueSeasonId: string | null }, fromProviderId: string, toProviderId: string): Promise<RemapPlayerRow[]>;
  /** The ids the league's players have at a provider. Don't use for: whose they are (`findPlayersNotAt`). */
  findPlayerExternalIds(sportLeagueId: string, providerId: string): Promise<string[]>;
}
