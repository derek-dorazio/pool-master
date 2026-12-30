import type { CompetitionFormat, EventGrouping, ProviderCode, ProviderDateSpan, ProviderLeagueWithProvider, ProviderSyncKind } from '../domain';

/** One kind a sport league syncs, and what its events ask of the provider league it reads. */
export interface LeagueKindSync {
  syncKind: ProviderSyncKind;
  providerCode: ProviderCode;
  providerName: string;
  /** What starts the provider's syncs (`Provider.syncStart`). */
  syncStart: ProviderLeagueWithProvider['provider']['syncStart'];
  /** Whether the provider names our own keys, so it feeds a test event it loaded. */
  namesOurKeys: boolean;
  /** How long after a completed event the provider league still corrects it (#2357); null when it does not say. */
  statCorrectionHours: number | null;
}

/** A Season bracket seat holding a team, on a Season slot. */
export interface SeasonSlotSeatTeam {
  seasonSlotId: string;
  /** The team in the seat; null for an empty seat, which still says its slot is seated. */
  participantId: string | null;
  /** The team's seed: its seat's, or the seat's its play-in match's winner takes; null for an unseeded or empty seat. */
  seed: number | null;
}

/** The provider mappings a new event of a Season is named at. */
export interface SeasonEventMappings {
  /** The mapping its league's events sync reads; null when that kind is not synced. */
  events: { sportLeagueProviderMappingId: string; providerRowId: string; providerCode: ProviderCode } | null;
  /** The mappings some sync of the league reads at a provider naming our own keys, one a provider. */
  ourKeys: ReadonlyArray<{ sportLeagueProviderMappingId: string; providerRowId: string }>;
}

/** The provider mappings a sport league's Games are named at. */
export interface SeasonGameMappings {
  /** The league's mappings of the provider asked that its syncs read, or of a league syncing nothing its mappings of it; none when no provider was asked. */
  atProvider: string[];
  /** Every mapping some sync of the league reads at a provider naming our own keys, once each. */
  ourKeys: ReadonlyArray<{ sportLeagueProviderMappingId: string; providerRowId: string }>;
}

/** A seed group and the Season competition its name is asked for. */
export interface SeasonSeedGroupKey {
  seedGroupId: string;
  sportLeagueSeasonCompetitionId: string;
}

/** A seed group as a match in it shows it: its code, its own name and the name it takes each Season. */
export interface SeedGroupNames {
  code: string;
  name: string;
  /** Its name in each Season competition asked that names it, by the Season competition's id (10h.2f). */
  seasonNames: ReadonlyMap<string, string>;
}

/** An event's Season, league and Season slots as a provider's sync of one kind reads the event by them. */
export interface EventFeedSeason {
  /** The league's mapping the sync of the kind reads. */
  sportLeagueProviderMappingId: string;
  providerLeague: ProviderLeagueWithProvider;
  /** The Season's id at that mapping; null when it has none. */
  providerSeasonId: string | null;
  timeZone: string;
  /** The event's Season slots, by id. */
  slots: ReadonlyArray<{
    id: string;
    slotDefinitionId: string;
    weekNumber: number | null;
    window: ProviderDateSpan | null;
    competition: { id: string; eventGrouping: EventGrouping; firstGameAt: Date | null };
  }>;
}

/** What a release asks of a seated event's bracket (`SportEventReleaseFacts`). */
export interface EventSeating {
  /** Its Season seats holding no team that hold its release; null when none of its slots has a seat (#2182). */
  emptySeatCount: number | null;
  /** The names of its competition's seed groups with no name this Season, in group order; none for an unseated event. */
  unnamedSeedGroups: string[];
}

/**
 * The sport catalog's facts an event's own reads and writes ask of its Season, league and Season
 * slots (#3993): each a named question by id. The events owner is handed it, and joins the answers.
 */
export interface EventSeasonReader {
  /**
   * The kinds each of these sport leagues syncs, in the kinds' own order; an empty list for a league
   * syncing none. One read, remembered for the request; none for no leagues.
   * Returns: the syncs of the league, which an event of it takes as `eventTakesSync` says.
   * Called by: the events owner, for how an event is fed.
   * Don't use for: a league's own sync settings (`SportLeagueRepository.findSettings` and its sync reads).
   */
  findSyncs(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, readonly LeagueKindSync[]>>;
  /**
   * The day-only synced slots around `now` whose day has begun in their league's time zone
   * (`isSeasonSlotDue`), by id: the ones a stored day cannot tell. One read.
   * Returns: the slots' ids, which a due read passes to its filter.
   * Called by: the events owner, before a read of the events with a slot due.
   * Don't use for: whether one slot has started (`hasSeasonSlotStarted`).
   * Due: a day-only slot whose day has begun: the due read that takes these ids acts on it.
   */
  findDaySlotsDue(now: Date): Promise<string[]>;
  /**
   * Every Season seat on these events' slots, with its team and seed (#2182, 10h.2c.5): a team on a
   * play-in seat with no seed line takes the seat's its match's winner is linked to (`playInSeedOf`).
   * One read, and one more of the links where such a seat holds a team; none for no events.
   * Returns: one row a seat, empty seats too, none for an event whose slots have no seat.
   * Called by: the events owner, for the seeds and seated teams of a seated event's field.
   * Don't use for: a bracket's own page (`BracketSeatRepository`).
   */
  findSeatTeams(sportEventIds: readonly string[]): Promise<SeasonSlotSeatTeam[]>;
  /**
   * The Season slots of these slot definitions in the league's Season before this one
   * (`previousSeasonIds`: the next lower championship year); none when it has no earlier Season. Two reads.
   * Returns: the slots' ids, in id order.
   * Called by: the events owner, for an event's previous edition (#2975).
   * Don't use for: the next Season (`SportLeagueSeasonRepository.findNextSeasonFacts`).
   */
  findPreviousSlotIds(at: { sportLeagueId: string; sportLeagueSeasonId: string; slotDefinitionIds: readonly string[] }): Promise<string[]>;
  /**
   * The provider mappings a new event of each of these Seasons is named at. One read; none for no Seasons.
   * Returns: each Season's, by its id; a Season not found is left out.
   * Called by: the events owner, creating events.
   * Don't use for: a Season's own provider id (`SportLeagueSeasonRepository.findSeasonProviderIdFacts`).
   */
  findEventMappings(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, SeasonEventMappings>>;
  /**
   * How a provider's sync of `kind` reads the event through its Season (#2182, #3288): the league's
   * mapping it reads, when it is this provider's, the Season's id there and the event's Season
   * slots. One joined read; null when the league's sync of the kind reads another provider, or none.
   * Returns: `EventFeedSeason`, whole.
   * Called by: the events owner, for an event's feed scope (`SportEventRepository.findFeedScope`).
   * Don't use for: whether the event is fed at all (`findSyncs`).
   */
  findFeedSeason(sportEventId: string, providerCode: ProviderCode, kind: ProviderSyncKind): Promise<EventFeedSeason | null>;
  /**
   * The provider games a root admin confirmed in each of these Season slots, at any mapping to the
   * provider (#2154, #2349). One read; none for no slots.
   * Returns: the provider's game ids by Season slot, a slot with none left out.
   * Called by: the events owner, for an event's field sync.
   * Don't use for: the games of the mapping an event's field is read from (`findPlacedGames`).
   */
  findConfirmedGameIds(seasonSlotIds: readonly string[], providerCode: ProviderCode): Promise<ReadonlyMap<string, readonly string[]>>;
  /**
   * The games a root admin confirmed on the event's Season slots through the league mapping its
   * field is read from at the provider (#2349), each with its slot: a game the feed names no place
   * for is in its slot's round (#2442). One read.
   * Returns: one row a game, by the provider's id; none for an event the provider does not sync.
   * Called by: `ProviderGameSlate`.
   * Don't use for: the Games already in a slot (`StartWatchGameReader.findPlacedGames`).
   */
  findPlacedGames(sportEventId: string, providerCode: ProviderCode): Promise<ReadonlyArray<{ seasonSlotId: string; providerGameId: string }>>;
  /**
   * What a release asks of the event's bracket: its seats and its seed groups still to fill. One
   * read for an unseated event, three for a seated one.
   * Returns: `EventSeating`, whole.
   * Called by: `EventReleaseFactsReader`.
   * Don't use for: the seats themselves (`BracketSeatRepository`).
   */
  findSeating(sportEventId: string): Promise<EventSeating>;
  /**
   * Whether the provider league the sport league's scores are read from scores this format (#2430, #3288). One read.
   * Returns: yes or no; no for a league whose scores are not synced.
   * Called by: `EventReleaseFactsReader`.
   * Don't use for: every format a mapping scores (`SportLeagueSeasonRepository.findScoredFormats`).
   */
  scoresFormat(sportLeagueId: string, format: CompetitionFormat): Promise<boolean>;
  /**
   * The seed groups matches are in, each with its name in the Seasons those matches are played in. One
   * read, remembered for the request; none for no ids.
   * Returns: each group by its id, one not found left out.
   * Called by: the events owner, for the group a match shows.
   * Don't use for: a competition's groups in order (`BracketSeatRepository`), or those still to name (`findSeating`).
   */
  findSeedGroups(asked: readonly SeasonSeedGroupKey[]): Promise<ReadonlyMap<string, SeedGroupNames>>;
  /**
   * The mappings a league's Games are named at (#2678, #3288): the ones `providerCode`'s game ids
   * are written at, and the ones naming our own keys. One read.
   * Returns: `SeasonGameMappings`; both empty for a league that does not exist.
   * Called by: the events owner, writing a bracket's or a sync's Games.
   * Don't use for: an event's own mappings (`findEventMappings`).
   */
  findGameMappings(sportLeagueId: string, providerCode: ProviderCode | null): Promise<SeasonGameMappings>;
}
