/**
 * Repository ports for the cross-sport catalog and event core (#235). Each covers its
 * entity's full operation set, including the unscoped reads a root admin needs (access
 * rule A1): the catalog is reference data, narrowed by filters, never paged (§16).
 */

import type { SportLeagueRatingSettings } from './player-rating-ports';
import type { EventWeekName } from '@poolmaster/contract';
import type { ProviderLeaguePace, ProviderOfLeague } from './provider-ports';
import type { WatchedSeasonSlot } from './upcoming-starts-ports';
import type { ProviderSyncFindingOpenCount } from './provider-sync-finding-ports';
import type {
  SportEventSyncDetail,
  SportEventWithRoundCount,
  EventPageNextSlot,
  SlotKindDefinition,
  SportEventSlotDefinition,
  ContestStatus,
  PlatformLockProfile,
  LockTime,
  StartPrecision,
  StartWithPrecision,
  AdminOverrideSyncEffect,
  TierSetKind,
  SeasonSlotStartTiming,
  EventKindSyncProvider,
  SlotWindow,
  SeasonSlotStatus,
  SeasonScheduleState,
  SportEventStatusMove,
  CalendarWeek,
  CompetitionFormat,
  CompetitionFieldSource,
  ScoringFamily,
  AutoReleaseCheck,
  BackgroundJobRequest,
  FieldOrderBasis,
  MatchFormat,
  ProviderCode,
  ProviderRowRef,
  MatchStatus,
  ProviderEventRef,
  ProviderEventScope,
  SportLeagueFeedMapping,
  SportEventParticipantStatus,
  EnterableFactsWrite,
  EventNameShape,
  HandEntryState,
  FedFactsWrite,
  CalculatedFactsWrite,
  SportLeagueParticipant,
  ParticipantType,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  ReleaseCheckKey,
  RoundResultFacts,
  Sport,
  SportConfig,
  SportEvent,
  SportEventContest,
  SportEventRoundMatchGameSideResult,
  SportEventParticipant,
  SportEventParticipantStanding,
  SportEventSlotParticipantValuation,
  SportEventRound,
  SportEventStatus,
  SportEventSlotTier,
  PlayOrderSlot,
  SportEventTierSlot,
  SlotOwnGroups,
  SlotTierSettings,
  SportLeague,
  SportLeagueSyncProviders,
  ContestTemplateSlot,
  LeaguePhase,
  TierProfileValues,
  PlatformTierProfile,
  PricingProfile,
  TierProfileLayout,
  ValuationSource,
  SportLeagueSyncProvider,
  SportLeagueSyncKindProvider,
  SportLeagueProviderMapping,
  SeasonSpan,
  SportLeagueSeason,
  SportLeagueSeasonSlot,
  SyncSeasonSlot,
  SlotKind,
  CurrentSeasonCandidate,
  ProviderDateSpan,
  ProviderSettings,
  TeamSetValue,
  ClutchCardProfiles,
} from '../domain';

export interface SportRepository {
  /**
   * One sport's row by id: its code for a sport league that names it. Don't use for: a sport by its
   * code (`findBySport`) or the sports list (`findAll`).
   */
  findById(id: string): Promise<SportConfig | null>;
  /**
   * One sport's row by its code, for code that knows the sport and needs its id or address.
   * Don't use for: the sports list (`findAll`).
   */
  findBySport(sport: Sport): Promise<SportConfig | null>;
  /**
   * Every sport, for the sports list and for naming each sport league's sport in the sport league
   * summaries and in Create contest's menu. Don't use for: one sport (`findById`, `findBySport`).
   */
  findAll(): Promise<SportConfig[]>;
}

export interface PlatformLockProfileRepository {
  /**
   * Every lock profile, by code, for the root admin's list. One read.
   * Called by: `PlatformLockProfileService.list`, which asks the sport catalog how many leagues name each.
   * Don't use for: the profile a sport league names (`findById`).
   */
  findAll(): Promise<PlatformLockProfile[]>;
  /**
   * The lock profile with this id, or null when none has it.
   * Don't use for: the root admin's list of them (`findAll`).
   */
  findById(id: string): Promise<PlatformLockProfile | null>;
  /**
   * These lock profiles, by id, in one read. Called by: `LockRuleReader` and
   * `EventLocksReader`, for the leagues that name them; remembered for the request.
   * Don't use for: the one a root admin edits or picks (`findById`), or the list (`findAll`).
   */
  findByIds(ids: readonly string[]): Promise<ReadonlyMap<string, PlatformLockProfile>>;
}

export interface SportLeagueFilters {
  sportId?: string;
}

/** A sport league's details. Whether it is on is not one of them: that is `setActive`'s alone. */
export type SportLeagueEdit = Partial<Pick<SportLeague, 'name' | 'autoReleaseDaysBeforeStart' | 'platformTierProfileId' | 'pricingProfile' | 'platformScoringProfileId' | 'platformRatingProfileId' | 'platformLockProfileId' | 'playerPlatformTierProfileId'>>;

/**
 * Which provider league some of a sport league's sync kinds read (#3288): its mapping to it is
 * made when missing, then named by each kind's row; null removes those kinds' rows and keeps the
 * mapping.
 */
export interface SportLeagueSyncProvidersWrite {
  syncKinds: readonly ProviderSyncKind[];
  providerLeagueId: string | null;
}

/**
 * What still uses a sport league, each a reason it cannot be deleted (#1400). Its participants
 * are counted (#1853).
 */
export interface SportLeagueUses {
  /** Events of the sport league, every year. */
  sportEventCount: number;
  /** Contest setups offered for its events. */
  contestTemplateCount: number;
  /** Event page offers on its slots. */
  eventPageCount: number;
  /** Leagues' season cups for it. */
  cupCount: number;
  /** Its participants (#1853): each belongs to it alone, so they go first. */
  participantCount: number;
}

/** A sport league a provider's sync creates the events of, with its selected provider league's pace. */
export interface EventSyncedLeague extends SportLeagueSyncProviders {
  /** The mapping its events sync reads (#3288), whose provider league paces the league. */
  eventsMapping: SportLeagueProviderMapping;
  providerLeaguePace: ProviderLeaguePace;
}

/** A sport league's provider mapping as its owner holds it: which provider league it names is an id, and what that is the provider data owner's. */
export interface SyncMappingRef {
  id: string;
  providerLeagueId: string;
}

/** A sport league with the mapping each synced kind reads, one entry a kind, in the kinds' order. */
export interface SportLeagueSyncRows extends Omit<SportLeagueSyncProviders, 'syncProviders'> {
  syncs: ReadonlyArray<{ syncKind: ProviderSyncKind; mapping: SyncMappingRef }>;
}

/** A sport league as a sync reads its provider, before the provider's own rows (`SportLeagueRepository.findFeedLeague`). */
export interface SportLeagueFeedLeague extends Omit<SportLeagueFeedSource, 'syncProviders'> {
  syncs: SportLeagueSyncRows['syncs'];
}

/** A mapping some sync of a league reads, with its provider. */
export interface LeagueSyncMapping extends SyncMappingRef {
  provider: ProviderOfLeague;
}

/**
 * A sport league's definitions a provider's values are mapped to (#3282), each with its own key or
 * code, and the provider mapping the league syncs from.
 */
export interface SportLeagueDefinitions {
  sportLeagueId: string;
  sportLeagueName: string;
  /** Each mapping some sync of the league reads (#3288), once, in the sync kinds' order; empty for a league that syncs from none. */
  syncMappings: readonly SyncMappingRef[];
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

/** A sport league's definitions, each mapping it syncs from with its provider (`SportLeagueSyncReader.findMappingDefinitions`). */
export interface LeagueMappingDefinitions extends Omit<SportLeagueDefinitions, 'syncMappings'> {
  syncMappings: readonly LeagueSyncMapping[];
}

/** When a league's drafts are released on their own (`SportLeagueRepository.findReleaseSettings`), and the time zone their window is judged in. */
export type SportLeagueReleaseSettings = Pick<SportLeague, 'isActive' | 'autoReleaseDaysBeforeStart' | 'timeZone'>;

/** What an event the sync makes in a league starts with (`SportLeagueRepository.findEventDefaults`): the time zone its timed starts are read in and its tier profile. */
export type SportLeagueEventDefaults = Pick<SportLeague, 'id' | 'timeZone' | 'platformTierProfileId'>;

/** Sport leagues one Provider row answers for: whose findings are raised together. */
export interface LeaguesOfProvider {
  provider: ProviderRowRef;
  sportLeagueIds: string[];
}

export interface SportLeagueRepository {
  /**
   * Whether there is such a sport league, on or off (#3981).
   * Called by: `SportLeagueService`, for the participant routes that answer 404 without it.
   * Don't use for: several leagues (`findExistingIds`); a league about to be read, which that read
   * answers null for.
   */
  existsById(id: string): Promise<boolean>;
  /**
   * One sport league's settings (#3981), its own row whole. Null for an unknown league.
   * Called by: `SportLeagueService`, for a root admin's league settings and their edit.
   * Don't use for: its name alone (`findNames`); the provider its syncs read (`SportLeagueSyncReader.findSyncProvidersOf`);
   * what an automatic release or a player tier set asks (`findReleaseSettings`,
   * `findPlayerTierProfileId`).
   */
  findSettings(id: string): Promise<SportLeague | null>;
  /**
   * These sport leagues' names, by id (#3981); an unknown id is left out. One statement.
   * Called by: the Activity page, and the refusal that names a league still in use. An email
   * headed by an event has its league's name already (`SportEvent`, `SportEventNotice`), and a
   * championship, cup or
   * history page reads it with the contest's Season (`ChampionshipSeasonReader.findIdentities`).
   * Don't use for: a league's web address (`findAddresses`) or anything it is set to (`findSettings`).
   */
  findNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * When the league's drafts are released on their own, and the time zone that window is judged in
   * (#3981). Null for an unknown league.
   * Called by: `SportEventService`, for the automatic release and the ready checks.
   * Don't use for: the league's other settings (`findSettings`).
   */
  findReleaseSettings(id: string): Promise<SportLeagueReleaseSettings | null>;
  /**
   * What a league's locks are worked out by (#3077): its time zone and the lock profile it names;
   * null for no such league. One read. Called by: `LockRuleReader`, which adds the profile's own numbers.
   * Don't use for: the lock of a slot already stored (`SportLeagueSeasonRepository.findSlotLockFacts`),
   * or the league's other settings (`findSettings`).
   */
  findLockSettings(id: string): Promise<SportLeagueLockSettings | null>;
  /**
   * What an event made in the league starts with (#3981). Null for an unknown league.
   * Called by: `SportEventService`, for the import of a Season's events.
   * Don't use for: the profile's tiers (`PlatformTierProfileRepository.findBySportLeague`).
   */
  findEventDefaults(id: string): Promise<SportLeagueEventDefaults | null>;
  /**
   * The league's name and current Season id, null while it has none (#3981). Null for an unknown league.
   * Called by: `SportLeagueService.createTestSlot`, which adds the slot to that Season;
   * `SportLeaguePageReader`, for the Season whose rosters the League page shows; `ProviderRemapRows`,
   * for the Season whose teams it re-maps.
   * Don't use for: a sync's Season (`SportLeagueSyncReader.findSyncProvidersOf`).
   */
  findCurrentSeason(id: string): Promise<Pick<SportLeague, 'name' | 'currentSeasonId'> | null>;
  /**
   * The tier profile the league's player tier sets are laid out by (#3981); null for a league with
   * none, and for an unknown league.
   * Called by: `PlayerTierSetService`, which builds no set without one.
   * Don't use for: the team tier profile, or a profile's tiers (`PlatformTierProfileRepository`).
   */
  findPlayerTierProfileId(id: string): Promise<string | null>;
  /**
   * In the platform's sport league order: the sport's display order, then the league's own
   * (unordered ones after), then name (#3140, #3222). Template reads list leagues in the same order.
   * Don't use for: one league's settings (`findSettings`).
   * Cases:
   * - every-league: no filter, every sport league
   * - one-sport: the leagues of the named sport
   */
  findAll(filters: SportLeagueFilters): Promise<SportLeague[]>;
  /**
   * Writes the sport league's details (`SportLeagueEdit`); its switch is `setActive`'s (#3023).
   * `jobs`, when given, are written in the same transaction, such as a new lock profile's lock
   * refreshes (#3080): an edit that fails queues nothing.
   */
  edit(id: string, details: SportLeagueEdit, options?: { jobs?: readonly BackgroundJobRequest[] }): Promise<SportLeague>;
  /**
   * Turns the sport league on or off, the one writer of `isActive` (#3024). It is a root admin's
   * switch, not a lifecycle: nothing else moves it and nothing follows a move
   * (`rules/domain-model-conventions-rules.md` §1 *Lifecycle*).
   */
  setActive(id: string, isActive: boolean): Promise<SportLeague>;
  /**
   * Writes which provider league each of `write.syncKinds` reads (#3288), in one transaction: the
   * mapping is made when missing, and each kind's row names it, or goes with a null provider league.
   * The other kinds' rows are left alone; the service decides which kinds go together.
   */
  setSyncProviders(id: string, write: SportLeagueSyncProvidersWrite): Promise<void>;
  /**
   * Maps the league to a provider league when it is not yet (#3288): what a re-map onto a provider
   * league does first. Inserted only where missing, by the same function `setSyncProviders` maps with
   * (the one writer of the table outside migrations), and answers the mapping's id. It selects no
   * sync: which provider league a sync reads is `syncProviderOf`'s answer alone, never whether a
   * mapping exists, so a mapping no switch follows is left in place, harmless.
   */
  ensureMapping(id: string, providerLeagueId: string): Promise<string>;
  /**
   * The provider league each of these sport leagues' events sync reads, by sport league id (#3288);
   * a league whose events are not synced is left out. One read of the leagues' sync rows and one of
   * the mappings they name, however many leagues.
   * Called by: `LeaguePollSizes`, which asks the providers' owner for each one's poll size.
   * Don't use for: the provider a sync will call, with its connection (`SportLeagueSyncReader.findFeedSource`); this
   * answers an id and nothing of the provider.
   */
  findEventsProviderLeagueIds(sportLeagueIds: readonly string[]): Promise<Map<string, string>>;
  /**
   * The provider mapping each of these sport leagues' sync of one kind reads (#3288), by sport
   * league id; a league not synced for that kind is left out. One read however many leagues, and
   * no ids read nothing.
   * Called by: `FinalBoxScoreWait`, for the box score sync's mapping, whose Game ids it names and
   * whose provider league's wait it asks the providers' owner for.
   * Don't use for: the provider a sync will call, with its connection (`findFeedSource`), or a
   * league's poll size (`LeaguePollSizes`).
   */
  findMappingsSyncing(sportLeagueIds: readonly string[], syncKind: ProviderSyncKind): Promise<ReadonlyMap<string, SyncMappingRef>>;
  /**
   * What one sport league's ratings are worked out by (#2028): its current Season and the profiles
   * it names, by id. Null for an unknown league. One read. Called by: `RatingFactsReader`.
   * Don't use for: its settings page (`findSettings`).
   */
  findRatingSettings(id: string): Promise<SportLeagueRatingSettings | null>;
  /**
   * Which pricing profile the league names (#4427), by its code. Null for an unknown league. One
   * read of the one column. Called by: `SportEventTierService`, which asks
   * `PricingProfileDefinitionReader` what that profile is, to price an event's field.
   * Don't use for: the league's settings page (`findSettings`).
   */
  findPricingProfile(id: string): Promise<PricingProfile | null>;
  /**
   * The league's positions a field picks from (#3715), each by its id with the baseline a player
   * with a short history is rated at. One read. Called by: `RatingFactsReader`.
   * Don't use for: a feed's position codes (`ProviderDefinitionMappingRepository.findPositionCodes`).
   */
  findRatedPositions(id: string): Promise<ReadonlyMap<string, number>>;
  /*
   * How many sport leagues name each of these profiles, by profile id; a profile none names is
   * absent. One grouped read each, one per kind of profile, for the profile lists and for what a
   * refused delete says (#3999): the profiles' owner holds no sport league.
   */
  /**
   * How many sport leagues name each of these tier profiles for their team tiers.
   * Called by: `ProfileService` (the root admin's tier profile list and refused delete).
   * Don't use for: scoring profiles (`countNamingScoringProfiles`).
   */
  countNamingTierProfiles(platformTierProfileIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * How many sport leagues name each of these scoring profiles.
   * Called by: `PlatformScoringProfileService.list`.
   * Don't use for: rating profiles (`countNamingRatingProfiles`).
   */
  countNamingScoringProfiles(platformScoringProfileIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * How many sport leagues name each of these rating profiles.
   * Called by: `PlatformRatingProfileService.list`.
   * Don't use for: scoring profiles (`countNamingScoringProfiles`).
   */
  countNamingRatingProfiles(platformRatingProfileIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * How many sport leagues name each of these lock profiles.
   * Called by: `PlatformLockProfileService.list`.
   * Don't use for: the profiles themselves (`PlatformLockProfileRepository.findAll`), or another
   * kind of profile (the `countNaming` read of that kind).
   */
  countNamingLockProfiles(platformLockProfileIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Each of these sport leagues' name and web address (its own URL segment and its sport's), by
   * sport league id, in one read; an id with no league is left out.
   * Called by: `EventPageReader`, which addresses each event page by its league, and
   * `AdminOverridePlaces`, which names the league of each standing override.
   * Don't use for: the league's settings or sync (`findSettings`, `SportLeagueSyncReader.findFeedSource`).
   */
  findAddresses(ids: readonly string[]): Promise<Map<string, SportLeagueAddress>>;
  /**
   * The provider mappings to this provider league that some league's sync of `kind` reads (#3288),
   * by mapping id; empty when no league syncs the kind from it.
   * Called by: `ProviderDocumentService`, which asks the events' owner for the events they read.
   * Don't use for: one league's own mappings (`SportLeagueSyncReader.findMappingDefinitions`).
   */
  findMappingIdsSyncing(providerLeagueId: string, kind: ProviderSyncKind): Promise<string[]>;
  /**
   * The provider mapping each of these sport leagues' syncs read, by kind (#3994), in no particular
   * order; an unknown id is left out. The provider league a mapping names is the provider data
   * owner's (`ProviderSettingsRepository`). One read.
   * Called by: `SportLeagueSyncReader`.
   * Don't use for: a league's name (`findNames`); every synced league (`findSyncedRows`).
   */
  findSyncRows(ids: readonly string[]): Promise<SportLeagueSyncRows[]>;
  /**
   * The active sport leagues whose events a provider's sync creates (domain-model-concepts §1 *The
   * sync owns events*, #1725), by name, each with the mapping each of its syncs reads. One read.
   * Called by: `SportLeagueSyncReader`.
   * Don't use for: leagues named by id (`findSyncRows`); the leagues reading one provider league
   * (`findSyncedReading`).
   */
  findSyncedRows(): Promise<SportLeagueSyncRows[]>;
  /**
   * Every sport league with its sport, its current Season's span and the mapping each of its syncs
   * reads (#1847), in the platform's sport league order (#3222). One read.
   * Called by: `SportLeagueOverviewReader`.
   * Don't use for: naming or choosing a league (`findNames`, `SportLeagueService.listSportLeagues`).
   */
  findOverviewRows(): Promise<SportLeagueOverviewRow[]>;
  /**
   * One sport league as each of its admin pages is headed (#1865): its sport, its switch, its time
   * zone, when its drafts are released, the tier profile it names, by id, and the mapping each of its
   * syncs reads; null for no such league. One read. Called by: `SportLeaguePageReader`.
   * Don't use for: its settings (`findSettings`); its syncs alone (`findSyncRows`).
   */
  findPageLeague(id: string): Promise<SportLeaguePageLeagueRow | null>;
  /**
   * The sport leagues with any sync run kept (#1847): one with none has not synced yet. One read.
   * Called by: `SportLeagueOverviewReader`.
   * Don't use for: whether a league is synced (`findSyncedRows`), or its runs.
   */
  findIdsWithSyncRuns(): Promise<Set<string>>;
  /**
   * The synced sport leagues whose sync of `kind` reads this provider league, by id. A league whose
   * events sync is off, or that is inactive, is not synced. One read.
   * Called by: `SportLeagueSyncReader`.
   * Don't use for: the mappings that read it, synced or not (`findMappingIdsSyncing`).
   */
  findSyncedReading(providerLeagueId: string, kind: ProviderSyncKind): Promise<string[]>;
  /**
   * The provider league the events sync of each of these sport leagues reads, by league id; an
   * inactive or unsynced league and an unknown id are left out. One read.
   * Called by: `SportLeagueSyncReader`.
   * Don't use for: a league whether or not it is active (`findEventsProviderLeagueIds`).
   */
  findSyncedEventsProviderLeagueIds(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The provider leagues some sync of the sport league reads, each once, in no particular order.
   * One read. Called by: `SportLeagueSyncReader`.
   * Don't use for: which kind reads which (`findSyncRows`).
   */
  findSyncedProviderLeagueIds(sportLeagueId: string): Promise<string[]>;
  /**
   * What a sync reads a provider by for the league (#2073): its name, its sport, the kind of
   * participant it holds and the mapping each of its syncs reads. Null when no such sport league
   * exists. One read. Called by: `SportLeagueSyncReader`.
   * Don't use for: the league's syncs alone (`findSyncRows`).
   */
  findFeedLeague(id: string): Promise<SportLeagueFeedLeague | null>;
  /**
   * The league's definitions of each kind a provider's values are mapped to, its Seasons' ids, and
   * the mappings its syncs read, each once, in the sync kinds' order (#3282); null for no such league.
   * Called by: `SportLeagueSyncReader`, which adds each mapping's provider.
   * Don't use for: the league's settings (`findSettings`).
   */
  findDefinitions(sportLeagueId: string): Promise<SportLeagueDefinitions | null>;
  /**
   * Locks a sport league about to be deleted (#1400); false when there is none. A cup, setup, event
   * page, event or participant made for it meanwhile either committed first, and is counted after
   * this, or waits and then fails once the league is gone. In the caller's unit of work.
   * Called by: `SportLeagueService.deleteSportLeague`.
   * Don't use for: an edit of the league, which its own write locks (`edit`).
   */
  lockForDelete(id: string): Promise<boolean>;
  /**
   * Deletes a sport league nothing uses (#1400), its Seasons and their slots with it, and every
   * league's favorite of it. The caller holds its lock (`lockForDelete`), has counted what uses it
   * and has removed its overrides (`AdminOverrideRepository.deleteOfSportLeague`), whose keys refuse
   * the delete otherwise. Called by: `SportLeagueService.deleteSportLeague`.
   * Don't use for: turning a league off (`setActive`).
   */
  delete(id: string): Promise<void>;
  /**
   * Which of these ids are sport leagues (#3982): the ids alone, for a save that names sport leagues
   * and refuses an unknown one (a league's favorites). An unknown id is left out; none for no ids. One read.
   * Don't use for: one league (`existsById`); their names (`findNames`); a sport league's row
   * (`findSettings`, `findAll`).
   */
  findExistingIds(ids: readonly string[]): Promise<string[]>;
  /**
   * The id and name of every sport league that is on, in the platform's sport league order (its
   * sport's display order, then its own, then name): what a league's favorites are chosen from
   * (#4267). One read. Called by: `LeagueSettingsService`.
   * Don't use for: the sport leagues whole, or those turned off (`findAll`); what named ids are
   * called (`findNames`).
   */
  findActiveNames(): Promise<SportLeagueName[]>;
}

/** What a sport league is called (`SportLeagueRepository.findActiveNames`). */
export type SportLeagueName = Pick<SportLeague, 'id' | 'name'>;

/** A sport league's name and web address (`SportLeagueRepository.findAddresses`). */
export interface SportLeagueAddress {
  name: string;
  sport: Sport;
  sportUrlSegment: string;
  sportLeagueUrlSegment: string;
}

/** A sport league as a sync reads its provider (`SportLeagueSyncReader.findFeedSource`). */
export interface SportLeagueFeedSource {
  name: string;
  sport: Sport;
  participantType: ParticipantType;
  /**
   * Each synced kind's provider mapping (#3288), with its provider league and provider rows, which
   * the sync's provider calls work for (#3383). Read through `syncProviderOf`.
   */
  syncProviders: readonly SportLeagueSyncKindProvider<SportLeagueFeedMapping>[];
}

export interface ParticipantRanking {
  participantId: string;
  ranking: number | null;
}

/**
 * The sport league is stored with the event, and its Season must be that league's (#2010). `providerRef` is the provider's id
 * for an event the sync creates (#2004): it is kept under its Season's league's selected provider
 * mapping, which must be that provider's. A test event has none. It names no status: an event is
 * created in `SPORT_EVENT_INITIAL_STATUS` (#3160).
 */
export type SportEventCreate = Pick<SportEvent, 'name' | 'venue' | 'location' | 'format' | 'startDate' | 'sportLeagueId' | 'sportLeagueSeasonId' | 'autoLifecycleEnabled'> & {
  providerRef?: ProviderEventRef;
  /** Its end with its precision (#3570), where it has one. */
  end?: StartWithPrecision;
  /** The Season slots it covers (#2004), in its own Season: a test event's test slot. */
  seasonSlotIds?: readonly string[];
};

/** undefined leaves a field alone; null clears a nullable one. */
export interface SportEventEdit {
  /** Null only from the events sync, for a week event, which stores no name (#2314). */
  name?: string | null;
  venue?: string | null;
  location?: string | null;
  /** The feed's format (#2430); a sync writes it only when the feed names one. */
  format?: CompetitionFormat;
  startDate?: Date;
  /** Its end with its precision (#3570): a day-only end stored at 00:00 UTC of its day; null clears it. */
  end?: StartWithPrecision | null;
  autoLifecycleEnabled?: boolean;
}

/** An event's own facts a root admin may correct (#3285): each given one is written, an omitted one kept. */
export interface SportEventFactValues {
  name?: string;
  /** Null clears it: a test event's alone, whose venue no feed writes, or a fill's removal. */
  venue?: string | null;
  /** Where the event is played (#3710); null clears it, as the venue. */
  location?: string | null;
}

/** A write of an event's own facts, saying who writes them (#3285): a feed's carries what it did to the overrides it met. */
export interface SportEventFactsWrite {
  sportEventId: string;
  values: SportEventFactValues;
  enterableFacts: EnterableFactsWrite;
  /** What follows the facts changing (#3884), written with them. */
  jobs: readonly BackgroundJobRequest[];
}

/**
 * The one write of a sport event's status (#3160): a declared move of `SPORT_EVENT_STATUS_MOVES`,
 * with what is written beside it. Any undeclared move does not compile.
 */
export type SportEventStatusMoveWrite = SportEventStatusMove & {
  /** Written with the status, for an event that completes without an end date of its own: the moment it completes, a time of day. */
  endDate?: Date;
  /**
   * Written with a release, DRAFT to SCHEDULED: when the event was released (#1865), and its
   * latest automatic release check in place of the one before (#1847), null for a release by hand.
   */
  release?: { releasedAt: Date; autoReleaseCheck: AutoReleaseCheck | null };
  /**
   * Written in the same transaction as the status, and only when the status moves, such as the
   * job that settles the event's contests (#1448): a move that rolls back queues nothing.
   */
  jobs?: readonly BackgroundJobRequest[];
};

export interface SportEventProviderSummary {
  activeEventCount: number;
  lastChangedAt: Date | null;
}

/**
 * The events a notification from a provider is about (#1498). `startedBy` is set for a notification
 * that play has started (#1499): it also finds the events still `SCHEDULED` that started by then,
 * which the lifecycle sweep has yet to move.
 */
interface ProviderNotifiedEventScope {
  providerCode: ProviderCode;
  sport: Sport;
  startedBy?: Date;
}

/** An event's own notification: the event the provider knows by `externalId`. */
export type ProviderIdNotifiedEventQuery = ProviderNotifiedEventScope & { externalId: string };

/** A game's notification: the events holding the Games its provider id is mapped to (#2007), by PoolMaster's ids. */
export type GameNotifiedEventQuery = ProviderNotifiedEventScope & { sportEventIds: readonly string[] };

/** A provider-linked event a notification may sync. */
export interface ProviderNotifiedEvent {
  /** PoolMaster's own id for the event (#1819). */
  sportEventId: string;
  sport: Sport;
  providerCode: ProviderCode;
  /** The provider's own id for the event; null for an event it finds by its Season slots, which has none (#2338). */
  externalId: string | null;
}

/** The counts a release's ready checks read of one event besides its admin counts and its own round count (#1823). */
export interface SportEventReleaseFacts {
  contestSetupCount: number;
  /** The active tiered and budget setups covering one of the event's slots: those the field's tiers and prices serve. */
  rosterSetupCount: number;
  /** Seats of the event's Season bracket holding no team; null when none of its slots has a seat (#2182). */
  emptySeatCount: number | null;
  /**
   * The names of the event's competition's seed groups that take a name each Season and have none
   * this Season (10h.2f), in group order; read only for a seated event, else empty.
   */
  unnamedSeedGroups: string[];
  /** Whether its sport league's selected provider scores the format asked about (#2430); null when none was asked about. */
  formatScored: boolean | null;
}

/** An event as a field sync reads it (`SportEventRepository.findFieldSyncTarget`). */
export interface FieldSyncTarget {
  id: string;
  status: SportEventStatus;
  sportLeagueSeasonId: string;
  sportLeague: { id: string; participantType: ParticipantType };
  slots: ReadonlyArray<{
    matchFormat: MatchFormat;
    fieldSource: CompetitionFieldSource;
    /** The provider places games in it only once a root admin confirms them (a rest-of-phase slot, #2349). */
    placesByConfirmedGames: boolean;
    /** The provider games a root admin confirmed in it. */
    placedGameIds: readonly string[];
  }>;
}

/** `SportEventRepository.findHandEntryState`'s answer: whether the event is a test event, and the kinds a provider feeds it by. */
export type SportEventHandEntryState = HandEntryState;

/** An event as a live-score publish reads it (`SportEventRepository.findLiveScoreTarget`). */
export interface LiveScoreTargetRead {
  id: string;
  status: SportEventStatus;
  /** When it is over by (`sportEventEndsBy`, #3570): a day-only end at the end of its local day; null with no end. */
  endsBy: Date | null;
  /** How long after it completes its provider still corrects it (#2357); null when its league is not synced. */
  syncCorrectionHours: number | null;
  /** Whether a Game of it is not decided: a completed event still takes its scores past its window (`eventTakesScores`, #3786). */
  holdsUndecidedGame: boolean;
  sportLeagueId: string;
  sport: Sport;
  scoringFamily: ScoringFamily;
  /** SEATS when any of its slots' competitions takes its field from its seats (10h.2d); an event never crosses competitions. */
  fieldSource: CompetitionFieldSource;
  /** Each slot it covers, by kind and match format: a draft takes scores when it plays only rounds of games (`eventTakesScores`, #3278). */
  slotDefinitions: Array<Pick<SportEventSlotDefinition, 'kindDefinition' | 'matchFormat'>>;
}

/** A DRAFT event the automatic release sweep may try (#1823). */
export interface SportEventAutoReleaseCandidate {
  id: string;
  /** When its next slot still to start starts (`nextSlotToStart`, #2049). */
  nextSlotStart: Date;
  syncProviderCode: ProviderCode;
  autoReleaseDaysBeforeStart: number;
}

/** One of a sport league's events a provider names by one of its ids (#3974): its id and its status now. */
export type SportEventAtProviderId = { id: string; status: SportEventStatus };

/**
 * How a provider league's event-scoped document names events (#3282): by its events read id, at the
 * mappings whose sync of `kind` reads it, and the Seasons those mappings name by the same id.
 */
export interface SportEventReadBy {
  sportLeagueProviderMappingIds: readonly string[];
  kind: ProviderSyncKind;
  eventReadId: string;
  sportLeagueSeasonIds: readonly string[];
}

/** An event and the sport league it is of. */
export interface SportEventOfLeague {
  id: string;
  sportLeagueId: string;
}

/** An event's id at a provider, to add where the event has none there (#3288). */
export interface SportEventProviderIdRow {
  sportEventId: string;
  providerId: string;
  sportLeagueProviderMappingId: string;
  externalId: string;
}

/** A Season a provider league names by an id, with its league (#3282). */
export interface SeasonNamedAtProvider {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
}

/** A Season's id at a provider mapping, to add where the Season has none there (#3288). */
export interface SeasonProviderIdRow {
  sportLeagueSeasonId: string;
  sportLeagueProviderMappingId: string;
  providerSeasonId: string;
}
/**
 * An event's identity and what names it, read without the rest of the row: `providerId` is the
 * code of its league's sync provider when that provider has an id for it, else null (#2004).
 */
export type SportEventLink = { id: string; name: string | null; weekName: EventWeekName | null; sportLeagueId: string; providerCode: ProviderCode | null };

/**
 * One of a Season's events an OPEN or ACTIVE contest covers, by the id the league's selected
 * provider mapping keeps for it (#2431): what the events sync checks its feed still lists.
 */
export interface CoveredProviderEvent {
  sportEventId: string;
  /** The event's id at the provider. */
  externalId: string;
  startDate: Date;
  status: SportEventStatus;
}

/**
 * One event's own row (`SportEventRepository.findRowById`): what is stored on the event itself, with
 * nothing read from its league, Season or slots.
 *
 * Don't use for: the name a screen shows (`SportEventNotice`, `SportEventLink`): a week event stores none.
 */
export interface SportEventRow {
  id: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** Its stored name; null for a week event, which stores none (#2314). */
  name: string | null;
  venue: string | null;
  location: string | null;
  format: CompetitionFormat | null;
  status: SportEventStatus;
  startDate: Date;
  /** Its end as stored, and how precise it is (#3570); null together. */
  endDate: Date | null;
  endDatePrecision: StartPrecision | null;
  autoLifecycleEnabled: boolean;
}

/** Which scoring family writes an event's results (`SportEventRepository.findScoringFamily`). */
export type SportEventScoringFamily = Pick<SportEvent, 'id' | 'scoringFamily'>;

/** An event's own row with whether its slots play matches or a whole field (`SportEventRepository.findWithMatchFormats`). */
export interface SportEventWithMatchFormats extends SportEventRow {
  slotDefinitions: ReadonlyArray<Pick<SportEventSlotDefinition, 'matchFormat'>>;
}

/** Which league an event is in and how each of its slots is played (`SportEventRepository.findAllWithMatchFormats`). */
export type SportEventMatchFormats = Pick<SportEventWithMatchFormats, 'id' | 'sportLeagueId' | 'slotDefinitions'>;

/**
 * An event as its play moves it (`SportEventRepository.findPlay`): its own row, the scoring family
 * that says when a slot's play is complete, and the slots it covers in play order.
 *
 * Don't use for: what a screen or an email shows of an event (`SportEvent`, `SportEventNotice`).
 */
export interface SportEventPlay extends SportEventRow {
  scoringFamily: ScoringFamily;
  slotDefinitions: ReadonlyArray<Pick<SportEventSlotDefinition, 'id' | 'slotKind' | 'matchFormat'>>;
}

/**
 * An event as an email about it names it (`SportEventRepository.findNoticeEvents`): its shown name
 * (`eventNameLabel`), start and status, the sport whose picture and link it carries, its league's
 * name, and what that league plays, which words it (`eventSportDefinition`).
 *
 * Don't use for: an email about a contest, whose windows and picks read the event's slots (`SportEvent`).
 */
export interface SportEventNotice extends Pick<SportEvent, 'id' | 'name' | 'weekName' | 'startDate' | 'status' | 'sport' | 'sportUrlSegment' | 'sportLeagueId' | 'participantType' | 'scoringFamily'> {
  sportLeagueName: string;
}

/**
 * What a provider reads an event by (`SportEventRepository.findFeedReference`): the provider each
 * kind of its facts is synced from and its ids there (`eventFeedRef`).
 *
 * Don't use for: whether a sync can run now (`SportEventSyncDetail`).
 */
export type SportEventFeedReference = Pick<SportEventSyncDetail, 'id' | 'sport' | 'sportLeagueId' | 'providerMappings' | 'kindSyncProviders'>;

/** An event as a line that only names it reads it (`SportEventRepository.findNames`). */
export type SportEventName = Pick<SportEvent, 'id' | 'name' | 'weekName' | 'sportLeagueId'>;

/** A draft event as the "still in draft" warning reads it: how to name it, and what its next slot's start is judged by (`nextSlotToStart`). */
export interface DraftEventToWarn extends SportEventNotice {
  /** The provider each kind it takes is synced from: whether a test slot's start is fed (#3706). */
  kindSyncProviders: readonly EventKindSyncProvider[];
  /** Its sport league's time zone, which a day-only start's day is read in (#3097). */
  timeZone: string;
}

/** A sport league's event a provider names, with the id it names it by. */
export interface SportEventAtProvider {
  id: string;
  externalId: string;
}

/**
 * A linked event as the events sync compares it with its provider's (`SportEventRepository.findSyncedByProviderRefs`):
 * its own row, its shown name for the run's report, the rounds it has and each slot's match format.
 */
export interface SyncedSportEvent extends SportEventRow, Pick<SportEvent, 'weekName'> {
  roundCount: number;
  slotDefinitions: ReadonlyArray<Pick<SportEventSlotDefinition, 'id' | 'matchFormat'>>;
}

/**
 * An event whose games or results are written (`SportEventRepository.findBracketSyncTarget`): how it
 * is fed, which says what it takes now, and its round count, which says which rounds are its final.
 */
export interface BracketSyncTarget extends SportEventSyncDetail {
  roundCount: number;
}

export interface SportEventRepository {
  /**
   * Whether there is such an event, a draft too: the guard of a read or action that answers 404
   * without it (#3981). One statement, one column.
   * Called by: `SportEventService.requireEvent`, for the event routes, and `LockTimeService.locksOf`,
   * to tell a missing event from a slot or Game it does not have.
   * Don't use for: anything about the event. A caller about to read it asks for that instead.
   */
  existsById(id: string): Promise<boolean>;
  /**
   * One event's own row (#3981): its stored name and place, status, dates, league and Season ids.
   * Null for an unknown event. One statement, no relations.
   * Called by: the status transition, a pick change's window check, a voided week's reopen, the
   * tier and price writes, the
   * entry and update of an event's own name and venue, the reschedule notice, a player's box score
   * entry and the findings that name an event's league, `SportEventService.requireReleasedEvent`.
   * Don't use for: the name a screen or email shows (`findNoticeEvents`, `findNames`); its slots or
   * how it is scored (`findPlay`); whether its syncs can run (`findSyncDetail`).
   */
  findRowById(id: string): Promise<SportEventRow | null>;
  /**
   * These events' own rows, as `findRowById` reads one, in no particular order; an unknown id is
   * left out. One statement.
   * Called by: the Overrides list, for the event facts overridden; the commissioner notices' check
   * of what is due; the contest notices' check that an event is still to be played; whether a
   * contest takes entries now, for its status and start (`ContestService.areEntriesOpen`,
   * `listOpenContestUsage`); the league each event's open failed jobs count under
   * (`ActivityService.countOpenFailuresByLeague`).
   * Don't use for: shown names (`findNoticeEvents`, `findNames`).
   */
  findRowsByIds(ids: readonly string[]): Promise<SportEventRow[]>;
  /**
   * Which scoring family writes one event's results (#3981). Null for an unknown event. One statement.
   * Called by: the entries of a round, a place, a finishing order and a round called off, which
   * refuse another family's event; the Re-settle's check that a slot is still complete.
   * Don't use for: its status, slots or match formats (`findPlay`, `findWithMatchFormats`).
   */
  findScoringFamily(id: string): Promise<SportEventScoringFamily | null>;
  /**
   * One event's sport (#3981), for a refusal's words. Null for an unknown event. One statement.
   * Called by: a bracket operation, a golf round entry and a finishing order entry, each only once
   * it refuses an event of another kind.
   * Don't use for: deciding anything about the event: its scoring family does (`findScoringFamily`).
   */
  findSport(id: string): Promise<Sport | null>;
  /**
   * One event's own row and each slot's match format (#3981): what a read or write of its field
   * asks, whether some slot plays FIELD and whether its seeds are locked. Null for an unknown event.
   * Called by: `EventFieldReader`, `SportEventParticipantService`, and the pick room and a roster
   * setup's preview, which show only a bracket's seeds.
   * Don't use for: how it is scored, or its slots' order (`findPlay`).
   */
  findWithMatchFormats(id: string): Promise<SportEventWithMatchFormats | null>;
  /**
   * The league each event is in and each slot's match format, in no particular order; an unknown id
   * is left out. One statement for the events the request has not read yet, none for the others.
   * Called by: `EventFieldReader`, for the fields of one fan-out's leaderboards.
   * Don't use for: how the events are scored, or their slots' order (`findPlays`).
   */
  findAllWithMatchFormats(ids: readonly string[]): Promise<SportEventMatchFormats[]>;
  /**
   * One event as its play moves it (#3981): its own row, its scoring family, and its slots in play
   * order. Null for an unknown event.
   * Called by: a root admin's slot status move, the bracket reads and edits.
   * Don't use for: only the family (`findScoringFamily`); what a contest page shows
   * (`findContestEvents`); whether a feed's sync can run (`findSyncDetail`).
   */
  findPlay(id: string): Promise<SportEventPlay | null>;
  /**
   * These events, as `findPlay` reads one, in one statement; an unknown id is left out.
   * Called by: `SlotStatusService`, which derives slot and event statuses for a set of events.
   * Don't use for: only their own rows (`findRowsByIds`); what a contest page shows
   * (`findContestEvents`).
   */
  findPlays(ids: readonly string[]): Promise<SportEventPlay[]>;
  /**
   * The slot definitions one event covers, in play order, each with its match format (#3981): whether
   * a slot is the event's first. Empty for an unknown event. One statement.
   * Called by: the go-live job, once a draft roster contest is past its cutoff.
   * Don't use for: the event's status or scoring family with them (`findPlay`).
   */
  findSlotsInPlayOrder(id: string): Promise<Array<Pick<SportEventSlotDefinition, 'id' | 'matchFormat'>>>;
  /**
   * These events as an email about them names them (#3981), in no particular order; an unknown id is
   * left out. One statement.
   * Called by: the commissioner notices, the automatic Re-settle's email, the event changed and
   * lock-moved emails, and the entry and squares receipts.
   * Don't use for: an email that shows a contest's picks by slot (`findContestEvents`); a name alone
   * (`findNames`); a status alone (`findRowsByIds`).
   */
  findNoticeEvents(ids: readonly string[]): Promise<SportEventNotice[]>;
  /**
   * These events as a contest on them is shown, picked by game and settled by (#3981): their shown
   * names and dates, Season and championship year, their sport league's sport facts and their slots
   * in play order. No particular order, one statement; an unknown id is left out. Reads no provider
   * id, no sync provider and no round.
   * Called by: the contest pages and boards, the weekly pick sheets, contest settlement and setup,
   * the contest summary in an email and the entry reminders.
   * Don't use for: how a provider feeds them (`findSyncDetails`); how many rounds they have
   * (`findWithRoundCounts`); their status and dates alone (`findRowsByIds`), with their match
   * formats (`findAllWithMatchFormats`), or what heads an email (`findNoticeEvents`).
   */
  findContestEvents(ids: readonly string[]): Promise<SportEvent[]>;
  /**
   * These events with how many rounds each has (#3981), in no particular order and one statement; an
   * unknown id is left out.
   * Called by: the event's own page and root admin screen (`SportEventService`), the standings and
   * contest-started emails, which say how many rounds are played.
   * Don't use for: a contest page or pick sheet, which shows no round count (`findContestEvents`).
   */
  findWithRoundCounts(ids: readonly string[]): Promise<SportEventWithRoundCount[]>;
  /**
   * What a provider reads one event by (#3981): the provider each kind of its facts is synced from
   * and its ids there (`eventFeedRef`). Null for an unknown event. Two statements: the event, and its
   * league's syncs of the sport catalog.
   * Called by: the event sync jobs, which also read its sport for the run's scope; the box score
   * sync; the stored document of one event.
   * Don't use for: whether a sync can run on it now (`findSyncDetail`).
   */
  findFeedReference(id: string): Promise<SportEventFeedReference | null>;
  /**
   * How one event is fed (#3981): what a sync, a release check or a provider-id screen needs to
   * know about it. Whether each kind's sync can run now, the provider it reads, the event's ids at
   * its providers and the latest automatic release check. Null for an unknown event.
   * Called by: Sync now, the feed's bracket load, the automatic release, the removal of a correction.
   * Don't use for: showing or scoring an event (`findContestEvents`, `findPlay`); one provider's
   * codes for its Season and slots (`findFeedScope`).
   */
  findSyncDetail(sportEventId: string): Promise<SportEventSyncDetail | null>;
  /**
   * How these events are fed, as `findSyncDetail` reads one, in one statement and one of their
   * leagues' syncs, however many events; an unknown id is left out.
   * Called by: the event lists that say which syncs can run (`SportEventService`), the document
   * loads.
   * Don't use for: showing or scoring events (`findContestEvents`).
   */
  findSyncDetails(ids: readonly string[]): Promise<SportEventSyncDetail[]>;
  /**
   * An event whose games or results are about to be written (#3981): how it is fed, as
   * `findSyncDetail` reads it, and its round count, which says which rounds are its final. Null for
   * an unknown event.
   * Called by: `ProviderGameSlateService`, `MatchResultService`, `UnplacedGamesRead`.
   * Don't use for: a bracket's read or an edit of its pairings (`findPlay`); where live scores go
   * (`findLiveScoreTarget`).
   */
  findBracketSyncTarget(id: string): Promise<BracketSyncTarget | null>;
  /**
   * The event a provider's live scores are written to (#2182), by our id, with what decides whether
   * it takes them now and which scoring family writes them: its status and end, its provider's
   * correction window, its league, sport and scoring family, and where its competition's field
   * comes from. Null when no such event exists.
   */
  findLiveScoreTarget(id: string): Promise<LiveScoreTargetRead | null>;
  /**
   * The event a provider's field sync writes (#2182), by our id: its status, Season and league with
   * the kind of participant it holds, and each of its slots' match format, where its competition's
   * field comes from, whether the provider places games in it by a root admin's confirmation
   * (#2349) and the provider games confirmed in it. Null when no such event exists.
   */
  findFieldSyncTarget(id: string, providerCode: ProviderCode): Promise<FieldSyncTarget | null>;
  /**
   * Each slot definition's Season slots whose event is not over, in one read however many
   * definitions (#1316, #2010): the owning event DRAFT, SCHEDULED or IN_PROGRESS, the
   * one under way first, then the soonest to start. One list per definition asked for, in the
   * order asked; a Season slot no event owns yet is left out.
   * Called by: `EventPageService`, for the slot each offer is shown with.
   * Don't use for: the events themselves by id (`findContestEvents`).
   */
  findSlotsNotOver(sportLeagueCompetitionSlotIds: readonly string[], now: Date): Promise<EventPageNextSlot[][]>;
  /**
   * These events' shown names and their sport leagues' ids (#3981), in no particular order; an
   * unknown id is left out. One statement, and one more where any is a week event, which stores no name.
   * Called by: `ActivityService`, for the event each job is about, and the email of a contest whose
   * every event was cancelled, which lists them.
   * Don't use for: what heads an email about the event (`findNoticeEvents`); the provider that feeds
   * it (`findLinks`).
   */
  findNames(ids: readonly string[]): Promise<SportEventName[]>;
  /**
   * The events with these ids, id, name, sport league and the provider that feeds them, in one read
   * and one of their leagues' syncs; an unknown id is left out.
   * Called by: `IngestionService`, for the event each sync run is about.
   * Don't use for: names alone (`findNames`).
   */
  findLinks(ids: readonly string[]): Promise<SportEventLink[]>;
  /**
   * Which of the sport league's events a provider knows by these ids (#1253), each with that id, in
   * one read. One id can name several events, one per competition its games reach (#2154); another
   * league mapped to the same provider league never shares them (#2182).
   * Called by: the events sync's import, which skips a provider event already linked.
   * Don't use for: what the linked events hold (`findSyncedByProviderRefs`); which event a provider
   * document is for (`findIdsAtProviderId`).
   */
  findIdsByProviderRefs(providerCode: ProviderCode, sportLeagueId: string, externalIds: readonly string[]): Promise<SportEventAtProvider[]>;
  /**
   * The sport league's events a provider knows by these ids, each with that id and what the events
   * sync keeps current of it (#1727), in one read.
   * Called by: `SportEventService.keepProviderEventsCurrent`.
   * Don't use for: only which events are linked (`findIdsByProviderRefs`); the events a Season slate
   * reached by their slots (`findSyncedByIds`).
   */
  findSyncedByProviderRefs(providerCode: ProviderCode, sportLeagueId: string, externalIds: readonly string[]): Promise<Array<SyncedSportEvent & { externalId: string }>>;
  /**
   * What the events sync keeps current of these events, by our ids (#2338): those a Season slate
   * reached by their slots, and those read again under their locks. One read; an unknown id is left
   * out.
   * Called by: `SportEventService.keepProviderEventsCurrent`.
   * Don't use for: an event any other caller reads (`findRowById`, `findContestEvents`).
   */
  findSyncedByIds(ids: readonly string[]): Promise<SyncedSportEvent[]>;
  /**
   * The sport league's events a provider names by one id, each its id and status only, in one read,
   * by start: what a loader of that provider's documents finds a document's event by (#3974; the
   * test data sender, through `findSportLeagueEventsAtProviderId`). One id can name several events,
   * one per competition its games reach (#2154). Empty where none.
   *
   * Don't use for: the events sync's matching, which needs the ids it is linked by (`findIdsByProviderRefs`).
   */
  findIdsAtProviderId(providerCode: ProviderCode, sportLeagueId: string, externalId: string): Promise<SportEventAtProviderId[]>;
  /**
   * The ids of every event of the sport league, test events included, in one read.
   * Called by: `ActivityService`, whose league scope takes the jobs on any of its events.
   * Don't use for: how many events a league has (`countBySportLeagues`); the events themselves.
   */
  findIdsOfSportLeague(sportLeagueId: string): Promise<string[]>;
  /**
   * The ids of the league's events that its events provider names by an id of their own, by id: at
   * a provider naming our keys such an event is read by its own id. A Season slate's events have
   * none, and are read by their Season's id there (#2338). Real events only (#3290): a test event
   * takes its ids from the load of its document alone, and one made by hand holds none.
   * Called by: `ProviderIdentityMappingService`.
   * Don't use for: every event of a league (`findIdsOfSportLeague`).
   */
  findIdsNamedByEventsProvider(sportLeagueId: string): Promise<string[]>;
  /**
   * The events an event-scoped provider document is for (#3288), each its id and league only, by
   * id: the event a mapping names by the read id, and every event of the Seasons named that has no
   * id of its own at those mappings (an event found by its Season slots is read by its Season's id,
   * `feedEventIdOf`). Only events a sync of the kind may write (`syncMayWrite`). Two reads at most,
   * bounded by one Season's events.
   * Called by: `ProviderDocumentService`, for the syncs a FIELD or SCORES document starts.
   * Don't use for: one league's events by a provider's id (`findIdsAtProviderId`).
   */
  findReadBy(read: SportEventReadBy): Promise<SportEventOfLeague[]>;
  /**
   * Adds each of these ids where the event holds none at the provider yet, in one write, and
   * answers how many it added: one held there already (its own, from its own load) is left as it is.
   * Called by: `ProviderIdentityMappingService`.
   * Don't use for: the ids of an event being made (`createMany`) or a provider switch's
   * (`RemapEventRepository.writeGameMappings`).
   */
  addMissingProviderIds(rows: readonly SportEventProviderIdRow[]): Promise<number>;
  /**
   * Deletes these events' ids at a provider, in one write (#2338): an event a Season slate reaches by
   * its slots is found by Season and slot, so any id it still holds there (an older slate's, a week's)
   * names nothing.
   */
  deleteProviderRefs(providerCode: ProviderCode, sportEventIds: readonly string[]): Promise<void>;
  /**
   * The Season's events that hold an id at this provider mapping and play a Season slot an OPEN or
   * ACTIVE contest covers, neither test events nor completed nor cancelled (#2431), in one
   * read: each with that id, its start and its status.
   */
  findCoveredAtProvider(input: { sportLeagueSeasonId: string; sportLeagueProviderMappingId: string }): Promise<CoveredProviderEvent[]>;
  /**
   * Each event's active field as the provider's feed ids for its teams in the sport league, by
   * event id, in one read and one of the teams' ids (#2012): what a date window places by. An event with no field is left out.
   */
  findFieldFeedIds(providerCode: ProviderCode, sportLeagueId: string, sportEventIds: readonly string[]): Promise<Map<string, ReadonlySet<string>>>;
  /**
   * Where the event is in its provider's schedule (#2182), through its provider id's league mapping:
   * the provider league's code, the event's Season's id there, and the provider codes of its Season
   * slots, in one read. Null for an event the provider has no id for.
   */
  findFeedScope(sportEventId: string, providerCode: ProviderCode, kind: ProviderSyncKind): Promise<ProviderEventScope | null>;
  /**
   * The league's event slots due a player tier set now (`duePlayerSetSlots`), given the Season slot
   * its players' ratings are as of (null before one completes): the slot right after it, and any
   * released event's first slot still without a set. For the player tier set build alone. One
   * read, which reaches only the events with a player-set slot still to build, by start date then
   * name, each event's slots in play order.
   * Don't use for: listing a league's events, or a slot's tiers. Use `findTierSlots` for how each
   * slot of an event is tiered, and `findBuiltSlotIds` for whether a named slot holds a player set.
   */
  findPlayerSetDue(sportLeagueId: string, ratedAsOfSeasonSlotId: string | null, now: Date): Promise<PlayerSetDueSlot[]>;
  /**
   * DRAFT events with a Season slot still to start (by its status) after `after` and by `by`
   * (#2049), by start date then name. The caller judges the next slot to start
   * (`nextSlotToStart`) from the slots.
   * Due: a draft event whose slot starts within the window: the draft-event notice tells the root admin.
   * Don't use for: one named event (`findDraftToWarn`).
   */
  findDraftsWithSlotStartingWithin(after: Date, by: Date): Promise<DraftEventToWarn[]>;
  /**
   * One event as `findDraftsWithSlotStartingWithin` reads it, while it is still a draft: null once
   * released, and for an unknown event.
   * Called by: the "event still in draft" email's job, which asks again about the event it is for.
   * Don't use for: the sweep over every draft (`findDraftsWithSlotStartingWithin`).
   */
  findDraftToWarn(sportEventId: string): Promise<DraftEventToWarn | null>;
  /**
   * The event's previous edition (#2975): the events on its slot definitions' Season slots in its
   * sport league's previous Season (`previousSeasonIds`: the next lower championship year), never
   * an event found by an earlier start. Empty when the league has no previous Season, or no event
   * on those slots in it. Three reads.
   */
  findPreviousEditionIds(sportEventId: string): Promise<string[]>;
  /**
   * Creates the events in one insert, all or none, answering them in the order given (#1253).
   * An event's Season must be its own sport league's: the composite key refuses another's (#2010).
   * `written` names each event's id in the order given; the creator derives the new events' locks
   * in its unit of work (#3111). In the same insert an event with a `providerRef` (one its events
   * provider names by an id of its own) also gets its id at every other provider some sync of its
   * league reads that names our own keys (`Provider.namesOurKeys`, #3288): the event's own id, so
   * that provider's documents can name it the moment it exists. An event with no ref is one of a
   * Season's slate, read by its Season's id at every provider (#2338), and gets none. `jobs`, what
   * follows the events being made (#3884), are written in the same transaction.
   */
  createMany(inputs: readonly SportEventCreate[], written: { ids: readonly string[]; jobs: readonly BackgroundJobRequest[] }): Promise<SportEvent[]>;
  /**
   * `jobs`, when given, are written in the same transaction as the edit, such as a moved start's
   * "event changed" email jobs (#1464): an edit that fails queues nothing.
   */
  edit(id: string, edit: SportEventEdit, options?: { jobs?: readonly BackgroundJobRequest[] }): Promise<void>;
  /**
   * Takes these events' rows, in id order in one statement, in the caller's unit of work (#3113,
   * #3555): the first step of any write of an event's results, field, Games or tiers, before it
   * reads what it decides on, so two writers of one event take turns. An event already held by the
   * unit costs no statement; one that is gone takes nothing. With no unit of work open it throws.
   * Its place in the one lock order is `architecture-rules.md` §5.
   * Called by: every service that writes an event's rows, and the score and box score syncs.
   * Don't use for: the lock of a root admin's entry on a fact (`AdminOverrideEntries.lockFor`).
   */
  lockForWrite(sportEventIds: readonly string[]): Promise<void>;
  /**
   * The one write of a sport event's status (#3160): moves every one of `ids` still in one of the
   * move's `from` statuses to its `to`, in one guarded write, so of two callers making the same
   * change at once exactly one wins (#1159). Answers the ids this call moved. The move is a
   * declared one of `SPORT_EVENT_STATUS_MOVES`; `EventLifecycleService` is its one caller.
   */
  moveStatus(ids: readonly string[], move: SportEventStatusMoveWrite): Promise<string[]>;
  /**
   * Deletes the event with its rounds, tiers and field, and writes `jobs`, what follows the delete
   * (#3895), in the same transaction. Refuses nothing: the caller guards contests.
   */
  delete(id: string, jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Event participants per event, for each id asked about (0 where none).
   * Don't use for: the release checks, which count only a slot set's active rows with no tier or
   * price (`countUntieredActiveParticipants`, `countUnpricedActiveParticipants`).
   */
  countParticipants(sportEventIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Active field rows with no tier in one event slot's set (#2044): a root admin's readiness count
   * of the one event they open (#3974). An event can't be released while any remain in its first
   * slot's set (#431). One auto-tiering placed beyond a capped last tier (no tier, but a tier
   * source) is not counted: the league's layout leaves it out (#1844). Don't use for a list of
   * events: no list shows it. Nor for prices (`countUnpricedActiveParticipants`).
   */
  countUntieredActiveParticipants(slot: ValuedSlot): Promise<number>;
  /**
   * Active field rows with no price in one event slot's set (#2044): a root admin's readiness
   * count of the one event they open (#3974). An event can't be released while any remain in its
   * first slot's set (#93). Don't use for a list of events: no list shows it. Nor for tiers
   * (`countUntieredActiveParticipants`). A row is priced for every number of picks in one write
   * (`replaceSlotPrices`), so the fewest picks allowed answers for all (#4428).
   */
  countUnpricedActiveParticipants(slot: ValuedSlot): Promise<number>;
  /**
   * Tiers in each event slot's set of each kind asked (#2044, #2054): by set kind, then slot id,
   * for every kind and slot asked about (0 where none), in one grouped read however many. For an
   * event's summary, and the tier count of a contest's rules sentence and reminders
   * (`SportEventTierService.countTiersOfSet`).
   * Don't use for: how many are placed in each tier (`SportEventSlotTierRepository.countValuations`).
   */
  countTiers(sportEventSlotIds: readonly string[], setKinds: readonly TierSetKind[]): Promise<Map<TierSetKind, Map<string, number>>>;
  /**
   * The Season slots each event covers (#2004), in play order, for each id asked about (empty
   * where none), in a fixed number of reads however many events. Callers rely on play order:
   * `slotToStartNext` breaks a tie in start time by it.
   */
  findSlots(sportEventIds: readonly string[]): Promise<Map<string, SportLeagueSeasonSlot[]>>;
  /**
   * What is still to start on one event is judged from (#3278, `hasSlotLeftToStart`): its sport
   * league's time zone, a day-only start's day is read in (#3097), the provider each kind of its facts
   * is synced from (#3706), and each Season slot it covers with its status and posted start. Null for an unknown event. Two
   * statements: the event, and its league's syncs of the sport catalog.
   */
  findSlotStartTiming(sportEventId: string): Promise<EventSlotStartTiming | null>;
  /**
   * What a root admin's hand entry on the event writes through (#2074, #3290): whether it is a test
   * event, one covering a test slot, and the sync kinds a provider feeds it by (its
   * `kindSyncProviders`: a test event only those loaded as documents). Null when there is no such
   * event. One read and one of its league's syncs, for the hand entries' and the admin result writes' guards. The columns of its
   * own row and its league's scoring family come from the rows it reads anyway, and are remembered
   * for the entry behind it, so that entry's `findRowById` and `findScoringFamily` cost no statement.
   */
  findHandEntryState(sportEventId: string): Promise<SportEventHandEntryState | null>;
  /**
   * A new version of each event's results (#3113, `SportEvent.resultsVersion`, one more each), with
   * the jobs that follow the result changes, in one unit of work: written only by the event
   * derivations' results step. An id with no event moves nothing.
   */
  markResultsChanged(ids: readonly string[], jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * A new version of each event's field (#3688, `SportEvent.fieldVersion`, one more each): a write
   * changed its valuation or hand values. Written only by the event derivations' field step, in the
   * writer's unit of work. An id with no event moves nothing.
   */
  markFieldChanged(ids: readonly string[]): Promise<void>;
  /**
   * A new version of each event's schedule (#3114, `SportEvent.scheduleVersion`, one more each):
   * a write moved, or may have moved, when one of its picks is revealed, or a name a board shows of
   * it changed (#3910). In the writer's unit of work, or the follow-up job's that holds the events'
   * row locks. An id with no event moves nothing.
   */
  markScheduleChanged(ids: readonly string[]): Promise<void>;
  /**
   * The ids of the events whose field holds any of the participants (#3910), each once, in id
   * order: every event that shows them, finished or not. One statement.
   */
  findIdsFielding(participantIds: readonly string[]): Promise<string[]>;
  /**
   * The ids of the events played in any slot of a Season competition (#3914), each once, in id
   * order: every event whose board can show a name the competition holds this Season. One statement.
   */
  findIdsPlayingIn(sportLeagueSeasonCompetitionId: string): Promise<string[]>;
  /**
   * What says who sets the event's own name (#3285; `eventNameSourceOf`): whether it is a test
   * event, and its first Season slot's definition and competition. Null for an unknown event, or one
   * that covers no slot. One read.
   */
  findNameShape(sportEventId: string): Promise<EventNameShape | null>;
  /**
   * Writes an event's own name and venue (#3285), saying who writes them: a root admin's entry
   * (whose override the entry records itself), a test event's, or the events sync's, which carries
   * what it did to the standing overrides it met, applied in the same write.
   */
  writeFacts(write: SportEventFactsWrite): Promise<void>;
  /**
   * The numbers of the tiers no active field row is in, in one event slot's set (#2044), in tier
   * order (empty where none): a root admin's readiness count of the one event they open (#3974).
   * An event can't be released while its first slot's set has any: no entry could pick from them.
   * Don't use for a list of events: no list shows it.
   */
  findEmptyTierNumbers(sportEventSlotId: string): Promise<number[]>;
  /**
   * The automatic release sweep's candidates (#1823): DRAFT events with a slot starting after
   * `now` and by `horizon` (#2049), each with its next slot's start, of an active sport league whose event sync names a provider and whose automatic
   * release is on, each with what the sweep needs to judge its own window.
   * Due: an event whose first slot starts within the release horizon: auto-release releases it.
   */
  findAutoReleaseCandidates(now: Date, horizon: Date): Promise<SportEventAutoReleaseCandidate[]>;
  /**
   * Stores the event's latest automatic release check (#1847) in place of the one before, or
   * clears it with null (a root admin's release by hand).
   */
  recordAutoReleaseCheck(sportEventId: string, check: AutoReleaseCheck | null): Promise<void>;
  /** The event's latest automatic release check (#1847), or null before its first. */
  findAutoReleaseCheck(sportEventId: string): Promise<AutoReleaseCheck | null>;
  /**
   * Every DRAFT event whose latest automatic release check held it (#1847), with its shown name
   * and the checks it failed. One read, and one more for the weeks of those with no name of
   * their own.
   * Called by: `SportLeagueOverviewReader`.
   * Don't use for: one event's check (`findAutoReleaseCheck`).
   */
  findHeldDrafts(): Promise<SportLeagueHeldEvent[]>;
  /**
   * Events per sport league, for each id asked about (0 where none). One grouped count.
   * Don't use for: an event's participant count (`countParticipants`).
   */
  countBySportLeagues(sportLeagueIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Per provider asked about: its `SCHEDULED` or `IN_PROGRESS` events, and when any of its
   * events last changed (null where it has none).
   */
  summarizeByProviders(providerCodes: readonly ProviderCode[]): Promise<Map<ProviderCode, SportEventProviderSummary>>;
  /**
   * The event an event's own notification is about (#1498): the one the provider knows by
   * `externalId` (#2004), when it is in play. Unordered.
   * Cases:
   * - live-only: an `IN_PROGRESS` event only, as the scheduled live-score sweep reads them
   * - due-to-start: with `startedBy`, also a `SCHEDULED` auto-lifecycle event that starts by then
   * Due: an event in play, or a scheduled one starting by the notification's time: the live-score sweep pulls its scores.
   * Don't use for: a game's notification, which names its events by our ids
   * (`findNotifiedEventsOfGames`).
   */
  findNotifiedEventsByProviderId(query: ProviderIdNotifiedEventQuery): Promise<ProviderNotifiedEvent[]>;
  /**
   * The events a game's notification is about (#2007): those of the asked ids the provider syncs,
   * whether or not it has an id of its own for them (a game league's slate events have none,
   * #2338), when they are in play. Unordered; none for no ids.
   * Cases:
   * - live-only: `IN_PROGRESS` events only
   * - due-to-start: with `startedBy`, also `SCHEDULED` auto-lifecycle events that start by then
   * Due: an event in play, or a scheduled one starting by the notification's time: the live-score sweep pulls its scores.
   * Don't use for: an event's own notification, which names it by the provider's id
   * (`findNotifiedEventsByProviderId`).
   */
  findNotifiedEventsOfGames(query: GameNotifiedEventQuery): Promise<ProviderNotifiedEvent[]>;
  /**
   * The events the lifecycle sweep queues a go-live job for (#2913): `IN_PROGRESS`, or `SCHEDULED`
   * with a start by `now` (no contest window on an event opens before its start), that a contest
   * in one of `contestStatuses` covers; and `COMPLETED` ones that a contest in one of
   * `finishedEventContestStatuses` still covers, which missed going live (#2927). Held events too,
   * since a hold stops only the event's own status (#2642). Ids only, unordered: the job reads each
   * event again.
   * Due: an event whose contests' cutoff has come: the go-live job takes them live.
   */
  findIdsWithContestsAtCutoff(now: Date, contestStatuses: readonly ContestStatus[], finishedEventContestStatuses: readonly ContestStatus[]): Promise<string[]>;
}

export interface SportEventRoundSchedule {
  roundNumber: number;
  scheduledDate: Date;
  scheduledEndAt?: Date | null;
}

/** A round to create, on its event, in the Season slot of the event it is played in (#2006). */
export type SportEventRoundCreate = SportEventRoundSchedule & { sportEventId: string; seasonSlotId: string };

export interface SportEventRoundRepository {
  /**
   * Every round of the event, ordered by round number.
   * Don't use for: one round the caller can number (`findByNumber`), or several events
   * (`findBySportEvents`).
   */
  findBySportEvent(sportEventId: string): Promise<SportEventRound[]>;
  /**
   * The event's round of this number with its slot and schedule: what a score entered for the round
   * is checked on. Null when the event has no such round.
   * Don't use for: whether the event has the round, or its id (`findIdByNumber`), or the event's
   * rounds together (`findBySportEvent`).
   */
  findByNumber(sportEventId: string, roundNumber: number): Promise<SportEventRound | null>;
  /**
   * The id of the event's round of this number, null when the event has none: what a call-off checks
   * the round it names by, and what an email about a round is keyed on.
   */
  findIdByNumber(sportEventId: string, roundNumber: number): Promise<string | null>;
  /**
   * Every round of the events, in one read however many events (#3745): by event, then round number.
   * Don't use for: one event (`findBySportEvent`).
   */
  findBySportEvents(sportEventIds: readonly string[]): Promise<SportEventRound[]>;
  /** Creates the given rounds, of one event or several, in one insert (#1253). */
  createMany(rounds: readonly SportEventRoundCreate[]): Promise<void>;
  /** Reschedules existing rounds, all or none. `scheduledEndAt` left undefined is kept. */
  reschedule(sportEventId: string, rounds: readonly SportEventRoundSchedule[]): Promise<void>;
  /**
   * The results recorded in each of the event's rounds, by round id, grouped by status (#1889): two
   * grouped reads however many rounds and results. A round with nothing recorded is absent.
   */
  findResultFacts(sportEventId: string): Promise<Map<string, RoundResultFacts>>;
  /**
   * How many of each event's rounds are called off (#3679, `isRoundOfMatchesCalledOff`), in one
   * statement however many events: an event with none is absent.
   */
  countCalledOffRounds(sportEventIds: readonly string[]): Promise<Map<string, number>>;
}

/** undefined leaves a field alone; null clears it. */
export interface SportEventParticipantPatch {
  status?: SportEventParticipantStatus;
  ranking?: number | null;
  oddsToWin?: number | null;
  seedNumber?: number | null;
}

/** A new field row: the participant only; its status starts ACTIVE and its ranking, seed and odds empty. */
export interface SportEventParticipantCreate {
  participantId: string;
}

/** Who writes a field row's enterable facts by hand: a root admin (an override's entry), or a test event's own write. */
export type AdminFieldFactsWrite = Extract<EnterableFactsWrite, { overrideEffects: readonly [] }>;

/** Who writes a field row's enterable facts in a sync: the feed, with what the write does to the overrides it met. */
export type FedFieldFactsWrite = FedFactsWrite;

/**
 * One save of field rows outside the sync (#3286): a save that writes any of a row's ranking, seed,
 * odds or status says who writes them (a root admin's, or the feed's value a removed correction
 * held out, #3502); one that writes only tier moves carries none of them.
 */
export type SportEventParticipantFieldUpdates =
  | { enterableFacts: EnterableFactsWrite; entries: readonly SportEventParticipantFieldUpdate[] }
  | { enterableFacts: null; entries: readonly SportEventParticipantFieldUpdate<NoFieldFacts>[] };

/** A patch that writes none of a field row's enterable facts. */
export type NoFieldFacts = { readonly [Column in keyof SportEventParticipantPatch]?: never };

export interface SportEventParticipantFieldUpdate<Patch extends SportEventParticipantPatch = SportEventParticipantPatch> {
  id: string;
  updates: Patch;
  /**
   * A hand edit of the row's valuation in one event slot's set (#2044); undefined leaves every
   * valuation alone.
   */
  valuation?: {
    slot: Pick<SportEventTierSlot, 'id' | 'sportEventId'>;
    /** A manual move into another tier of the set, at this place in it. */
    tier: { sportEventSlotTierId: string; tierOrderIndex: number };
  };
}

/** A round row with its sport extension, when the sport has one and it has been scored. */
/** A field row's side result in one FIELD Game of its event (#2008). */
export interface FieldGameResultView {
  sportEventRoundId: string;
  roundNumber: number;
  /** The Game's status: a race's result is official once its Game is COMPLETED, a golf round once every golfer has finished it. */
  gameStatus: MatchStatus;
  /** When the Game was completed; null while it is not. */
  gameCompletedAt: Date | null;
  result: SportEventRoundMatchGameSideResult;
  updatedAt: Date;
}

/**
 * One field row with everything a field screen shows of it (#236): who it is, its valuation, its
 * standing and its own side results in FIELD Games, as a roster leaderboard's shown event reads it.
 *
 * Don't use for: a field list, which says what holds a value by hand too (use `FieldRowWithHandValues`).
 * Don't use for: scoring or ranking a field (use `ScoringFieldRow`); which teams are in the event
 * (use `FieldTeam`); a team's games or scores, which are the event's, not a field row's (use
 * `SportEventRoundMatchRepository.findResultsBySportEvent`, once for the event).
 */
export interface SportEventParticipantView {
  entry: SportEventParticipant;
  participant: SportLeagueParticipant;
  /**
   * The row's valuation in its event's first slot's set (#2044: today's only starting point, and
   * the set every field read shows); null when it has none there.
   */
  valuation: SportEventSlotParticipantValuation | null;
  standing: SportEventParticipantStanding | null;
  /**
   * This row's side result in each FIELD Game of its event (#2008), in round order: a race's one
   * Game, a golf round. A round with no side for the row (after a cut) has none.
   */
  fieldResults: FieldGameResultView[];
  /** Whether the participant is affiliated with the event's sport league — false flags an invite from elsewhere. */
  affiliatedWithSportLeague: boolean;
  /**
   * Whether the row's team holds one of the event's Season seats (`findSeatedTeams`, #2971); null
   * on an event none of whose slots has a seat, and for a player row. On a seated event whose
   * bracket is drawn, a team holding no seat is out of it. From the field read's own seat read.
   */
  holdsSeat: boolean | null;
}

/**
 * A field row with the standing root admin overrides that hold its valuation's tier by hand
 * (#3287), each null where the calculation's value stands: the root admin's field tab, a slot's field
 * on the pick page and what a write to a row answers with.
 *
 * Don't use for: a leaderboard, which shows no hand value (use `SportEventParticipantView`).
 */
export interface FieldRowWithHandValues extends SportEventParticipantView {
  handValues: { tierOverrideId: string | null };
}

/**
 * What scoring reads of one row picked from in an event: whether it is still in the field, its seed,
 * its standing and its own results in FIELD Games. A roster contest's settlement scores and ranks a
 * field from these alone, and so does its leaderboard in an event it is not showing.
 *
 * Don't use for: a price or a tier, which no score reads (use `SportEventParticipantView`); a team's
 * games (use `SportEventRoundMatchRepository.findResultsBySportEvent`, once for the event).
 */
export interface ScoringFieldRow {
  entry: Pick<SportEventParticipant, 'id' | 'sportEventId' | 'participantId' | 'status' | 'seedNumber'>;
  participant: Pick<SportLeagueParticipant, 'id' | 'name'>;
  standing: Pick<SportEventParticipantStanding, 'position' | 'status' | 'scoreToPar' | 'asOf'> | null;
  /** Its side result in each FIELD Game of the event, in round order, as `SportEventParticipantView.fieldResults`. */
  fieldResults: FieldGameResultView[];
  /** Whether its team holds a Season seat of the event, as `SportEventParticipantView.holdsSeat`. */
  holdsSeat: boolean | null;
}

/**
 * One picked row's own result lines in an event, as an opened leaderboard row shows how its picks
 * scored (#4096): what scoring reads of it, with its place in the event as shown.
 *
 * Don't use for: a whole field (`ScoringFieldRow`), or its price or tier (`SportEventTierService.pickValuesOfRows`).
 */
export type PickedFieldRow = Omit<ScoringFieldRow, 'standing'> & {
  standing: (NonNullable<ScoringFieldRow['standing']> & Pick<SportEventParticipantStanding, 'displayPosition'>) | null;
};

/**
 * How far one field row has played: whether it is still in the event, and its own results round by
 * round. What says which round the whole field has finished.
 *
 * Don't use for: a score or a place (use `ScoringFieldRow`).
 */
export interface RoundProgressRow {
  entry: Pick<SportEventParticipant, 'id' | 'status'>;
  standing: Pick<SportEventParticipantStanding, 'status'> | null;
  fieldResults: FieldGameResultView[];
}

/**
 * One team of a bracket as its picks are scored and a root admin's match labels name it: its name, its
 * seed and whether it withdrew.
 *
 * Don't use for: what a team scored or won, which its event's Games say (use
 * `SportEventRoundMatchRepository.findResultsBySportEvent`).
 */
export type BracketTeam = Pick<SportEventParticipant, 'id' | 'sportEventId' | 'participantId' | 'status' | 'seedNumber'> & { name: string };

/**
 * One team or competitor of an event's field as a member's screen names it: the field row and who it is.
 *
 * Don't use for: a seed, a price, a tier or a result (use `SportEventParticipantView`).
 */
export interface FieldTeam {
  id: string;
  participant: Pick<SportLeagueParticipant, 'id' | 'name' | 'shortName'>;
}

/**
 * An event as the field reads take it (#2227): its id, its sport league (against which each
 * participant's league is flagged), and whether any of its slots plays FIELD, which the caller
 * already knows from the event's slot definitions. Only such an event's FIELD matches are looked up.
 */
export interface FieldReadEvent {
  sportEventId: string;
  sportLeagueId: string;
  playsField: boolean;
}

export interface SportEventParticipantRepository {
  /**
   * One field row of an event with its seed, for a place, status or pick write that names the row.
   * Don't use for: an event's field (`findBySportEvent`), one row read as the field reads it
   * (`findFieldRow`), several rows (`findByIds`), or only which event a row is in (a pick change:
   * `findSportEventIdOf`).
   */
  findById(id: string): Promise<SportEventParticipant | null>;
  /**
   * Which event a field row is in, or null for no such row: the one event a pick change on that
   * row touches (#3973). One statement, no seat or participant read.
   * Don't use for: the row's status, seed or values. Use `findById`, or the pick sheet.
   */
  findSportEventIdOf(id: string): Promise<string | null>;
  /**
   * How many event fields hold the participant, in any year (#1400). One count.
   * Called by: `ParticipantService.delete`, under the participant's lock, which refuses the delete of one a field holds.
   * Don't use for: which events those are (`SportEventRepository.findIdsFielding`).
   */
  countByParticipant(participantId: string): Promise<number>;
  /**
   * The row of this id on the event's field, with its Season seat's seed: what a root admin's
   * change of one field row is checked on. Null for another event's row, and for a player row
   * (#2025), which is not on the field.
   * Don't use for: a row of any kind by its id alone (`findById`), or the whole field (`findBySportEvent`).
   */
  findOnField(sportEventId: string, sportEventParticipantId: string): Promise<SportEventParticipant | null>;
  /**
   * The status of the row of this id on the event's field, with no seat read: what a root admin's
   * move of its status starts from. Null where `findOnField` is.
   * Don't use for: a change that reads the row's seed (`findOnField`).
   */
  findFieldRowStatus(sportEventId: string, sportEventParticipantId: string): Promise<SportEventParticipantStatus | null>;
  /**
   * The rows with these ids, in no set order; an id with no row is left out (#1201).
   * Don't use for: one row (`findById`), or an event's field (`findBySportEvent`).
   */
  findByIds(ids: readonly string[]): Promise<SportEventParticipant[]>;
  /**
   * Ordered by seed, unseeded last. A seated event's rows carry their Season seats' seeds (#2182,
   * 10h.2c.5), as every read of a field row does.
   * Don't use for: several events (`findBySportEvents`), the player rows, which this leaves out
   * (`findPlayersBySportEvent`), or the field with its standings and valuations
   * (`findFieldForEvent`).
   */
  findBySportEvent(sportEventId: string): Promise<SportEventParticipant[]>;
  /**
   * The event's field rows a random draw deals from (#3973): each team row's id, participant and
   * status, in no order, and nothing else (no seed, seat, name or value). One statement.
   * Use it for: the automatic draw (`SelectionService.drawWhenDue`).
   * Don't use it for: the room or a field page (`findBySportEvent`, `findFieldForEvent`), or a pick
   * change's rows (`findPickSheetRows`).
   */
  findDrawRows(sportEventId: string): Promise<DrawFieldRow[]>;
  /**
   * The event's player rows (#2025, #2030): the rows a contest picking players picks from, each
   * pointing at its team's row. In no set order; one read.
   * Don't use for: the team rows, which this leaves out (`findBySportEvent`), several events
   * (`findPlayersBySportEvents`), or the player rows with their valuations
   * (`findPlayerFieldForEvent`).
   */
  findPlayersBySportEvent(sportEventId: string): Promise<SportEventParticipant[]>;
  /**
   * Several events' player rows in one read, as `findPlayersBySportEvent` reads one event's.
   * Don't use for: one event (`findPlayersBySportEvent`).
   */
  findPlayersBySportEvents(sportEventIds: readonly string[]): Promise<SportEventParticipant[]>;
  /**
   * Whether the event has any field row: a bracket's empty seats are reported only once its field is
   * loaded. Reads one id. Called by: `BracketSeatService`, following a change of seats or play-in links.
   * Don't use for: the rows (`findBySportEvent`).
   */
  hasField(sportEventId: string): Promise<boolean>;
  /**
   * Whether one of the event's slots has Season seats, so its seeds are its seats' and no field row holds one (10h.2c.5).
   * Don't use for: whether the event has any field row (`hasField`), or which teams its seats hold (`findSeatedTeams`).
   */
  isSeated(sportEventId: string): Promise<boolean>;
  /**
   * The participants of the teams the event's Season seats hold (#2971), seeded, unseeded or on a
   * play-in seat; null where none of its slots has a seat. A random draw on a seated event deals
   * only these. The field read's own seat read answers it.
   */
  findSeatedTeams(sportEventId: string): Promise<ReadonlySet<string> | null>;
  /**
   * Several events' fields in one read (#1201), each event's ordered by seed, unseeded last.
   * Don't use for: one event (`findBySportEvent`), or the fields with their standings and results
   * (`findFieldsForEvents`).
   */
  findBySportEvents(sportEventIds: readonly string[]): Promise<SportEventParticipant[]>;
  /**
   * An event's field with everything a field screen shows of a row, in seed order, unseeded last
   * (#1163) and what holds its tier by hand: the root admin's field tab. Each row's valuation
   * is in the set of the event slot `sportEventSlotId`, the event's tier-set slot, which the caller
   * asks `EventSetSlotReader.findContestSetSlots` for (#2044); none for an event with no such slot.
   *
   * Don't use for: the field valued for one slot (use `findSlotField`); scoring (use
   * `findScoringFields`); a leaderboard's shown event, which shows no hand value (use
   * `findFieldsForEvents`); which teams are in the event (use `findFieldTeams`, or `findBracketTeams`
   * for a bracket); a team's games or scores (use `SportEventRoundMatchRepository.findResultsBySportEvent`,
   * once for the event); one row (use `findFieldRow`); several events (use `findFieldsForEvents`); the
   * players of a player-pick contest (use `findPlayerFieldForEvent`); the rows and seeds alone (use
   * `findBySportEvent`).
   */
  findFieldForEvent(event: FieldReadEvent, sportEventSlotId: string | undefined): Promise<FieldRowWithHandValues[]>;
  /**
   * An event's field as the pick page of one slot shows it (#2044): the whole row, valued in the set
   * of the slot the event plays in `seasonSlotId`, in seed order, unseeded last. A row has no
   * valuation when the event plays no such slot.
   *
   * Don't use for: a field not asked about for one slot (use `findFieldForEvent`), or scoring (use
   * `findScoringFields`).
   */
  findSlotField(event: FieldReadEvent, seasonSlotId: string): Promise<FieldRowWithHandValues[]>;
  /**
   * The event's player rows as the leaderboard of a contest picking players shows them (#2030): each
   * with its participant and valuation. A player row plays no match of its own, so it has no results.
   * Each row's valuation is in the player set of the first of `coveredSeasonSlotIds` (the contest's
   * covered slots of the event, in play order) that holds one, the set the contest picks from; none
   * when no covered slot holds one. In no set order; one read.
   *
   * Don't use for: settling or scoring those players (use `findScoringPlayers`); the event's teams or
   * competitors (use `findFieldForEvent`); a player's Game scores (use
   * `GamePlayerScoreRepository.findCompositeTotals`); the player rows' own columns (use
   * `findPlayersBySportEvent`).
   */
  findPlayerFieldForEvent(event: FieldReadEvent, coveredSeasonSlotIds: readonly string[]): Promise<SportEventParticipantView[]>;
  /**
   * The events' fields as leaderboards show them, in the same few statements however many events
   * (#1315): the rows `findFieldForEvent` answers, without what holds a value by hand. Each event's
   * participants are flagged against its own sport league: in the order of `events`, then in seed order.
   * For the shown event of a leaderboard, or of leaderboards built for many contests at once. `sportEventSlotIds` names
   * each event's tier-set slot by the event's id, as `findFieldForEvent` takes one.
   *
   * Don't use for: a field list (use `findFieldForEvent`); events scored but not shown (use
   * `findScoringFields`); any event's games or scores; the rows and seeds alone (use
   * `findBySportEvents`).
   */
  findFieldsForEvents(events: readonly FieldReadEvent[], sportEventSlotIds: ReadonlyMap<string, string>): Promise<SportEventParticipantView[]>;
  /**
   * The events' fields as scoring reads them, in the same few statements however many events: in the
   * order of `events`, then in seed order, unseeded last. For settling a roster contest, and for its
   * leaderboard's events that are scored and not shown.
   *
   * Don't use for: a field shown on a screen (use `findFieldForEvent`); the players of a player-pick
   * contest (use `findScoringPlayers`); how far the field has played (use `findRoundProgress`).
   */
  findScoringFields(events: readonly Pick<FieldReadEvent, 'sportEventId' | 'playsField'>[]): Promise<ScoringFieldRow[]>;
  /**
   * The event's player rows as a contest picking players scores them (#2030): who each is, with no
   * results of its own. In no set order; one read.
   *
   * Don't use for: the players with their tiers and prices (use `findPlayerFieldForEvent`), or their
   * Game scores (use `GamePlayerScoreRepository.findCompositeTotals`).
   */
  findScoringPlayers(sportEventId: string): Promise<ScoringFieldRow[]>;
  /**
   * The named rows of the event with their own result lines (#4096): an entry's picks, teams or
   * competitors or players, in no set order. Only these rows' results are read, never the field's. A
   * player row plays no match of its own, so it has no results and holds no seat.
   *
   * Don't use for: a whole field (use `findScoringFields`, `findFieldForEvent`); the row alone (use
   * `findByIds`).
   */
  findPickedRows(event: Pick<FieldReadEvent, 'sportEventId' | 'playsField'>, sportEventParticipantIds: readonly string[]): Promise<PickedFieldRow[]>;
  /**
   * The highest round any of the event's field has a scored result in (#4096), 0 before the first:
   * what tells a golfer's unplayed rounds without reading the field. One statement.
   *
   * Don't use for: which rounds have finished (use `findRoundProgress`).
   */
  findHighestStartedRound(sportEventId: string): Promise<number>;
  /**
   * How far each row of the event's field has played, round by round, in no set order: what the
   * standings emails tell the last finished round by.
   *
   * Don't use for: scores or places (use `findScoringFields`), or an event of head-to-head matches,
   * whose rounds are its Games' (use `SportEventRoundMatchRepository.findResultsBySportEvent`).
   */
  findRoundProgress(event: Pick<FieldReadEvent, 'sportEventId' | 'playsField'>): Promise<RoundProgressRow[]>;
  /**
   * The teams of the events' brackets, in the same few statements however many events: name, seed
   * (a seated event's from its Season seats) and status, by event in id order, then by seed, unseeded
   * last. What a bracket contest's picks are scored against, with the event's Games, and what the root
   * admin's screens label an event's matches with.
   *
   * Don't use for: a field a contest picks a roster from (use `findScoringFields`); the names a
   * member's screen shows (use `findFieldTeams`).
   */
  findBracketTeams(sportEventIds: readonly string[]): Promise<BracketTeam[]>;
  /**
   * Who is on one event's field, by name; null for an unknown event. For a member's screen that names
   * an event's teams, and for the names behind Create contest's Covers count on an event of
   * individuals (`OfferingParticipantsReader`).
   *
   * Don't use for: anything a team is worth or has scored (use `findFieldForEvent` or
   * `findScoringFields`), or a bracket's seeds (use `findBracketTeams`).
   */
  findFieldTeams(sportEventId: string): Promise<FieldTeam[] | null>;
  /**
   * One field row of the event with everything a field screen shows of it, or null when the event has
   * no such row: what a write to that row answers with. Valued as `findFieldForEvent` values a row.
   *
   * Don't use for: the whole field (use `findFieldForEvent`), or the row's own columns alone (use
   * `findById`).
   */
  findFieldRow(event: FieldReadEvent, sportEventParticipantId: string, sportEventSlotId: string | undefined): Promise<FieldRowWithHandValues | null>;
  /**
   * The named rows of an event's pick sheet, as a pick change checks them (#3973): of `ids`, each
   * that is a row of the event's set of `setKind` (a team row for a FIELD set, a player row for a
   * PLAYER set), with only its id, participant and status, and its tier and price in
   * `sportEventSlotId`'s set, null where it has none or no slot is given (an event holding no set).
   * An id that is not such a row is left out. One statement, in no set order, however large the
   * field; no name, ranking, seed or result.
   * Use it for: a pick change's picked row and the rows its entry holds
   * (`SportEventTierService.getPickSheetRows`).
   * Don't use for: the room or anything shown on a screen (`findBySportEvent` with the tier
   * service's `roomPickSet`), a field page (`findFieldForEvent`), or a budget's
   * cheapest open places (`findCheapestOpenRows`).
   * Cases:
   * - team-rows: a FIELD set, the event's team rows (no team row of their own)
   * - player-rows: a PLAYER set, the event's player rows
   */
  findPickSheetRows(query: PickSheetRowsQuery): Promise<PickSheetFieldRow[]>;
  /**
   * The cheapest rows of an event's pick sheet an entry could still add (#3973): rows of the set of
   * `setKind` in the field (`IN_FIELD_STATUS`) and priced in `sportEventSlotId`'s set, leaving out
   * `excludingIds` (the entry's own picks), cheapest first, at most `limit`. What a budget lineup's
   * cheapest fill of its open places needs. One statement; none when no slot is given or `limit` is 0.
   * Use it for: a budget pick change's answer (`SportEventTierService.getCheapestOpenRows`).
   * Don't use for: the named rows a pick change checks (`findPickSheetRows`), or the room's field.
   * Cases:
   * - team-rows: a FIELD set, the event's team rows
   * - player-rows: a PLAYER set, the event's player rows
   */
  findCheapestOpenRows(query: CheapestOpenRowsQuery): Promise<PickSheetFieldRow[]>;
  /** How many different participants the events' fields hold between them: a season's teams (#836). */
  countDistinctParticipants(sportEventIds: readonly string[]): Promise<number>;
  /**
   * Adds participants to an event's field, all or none. Each of these field writes takes the
   * background jobs it causes (#1466) and writes them with it.
   */
  createMany(sportEventId: string, rows: readonly SportEventParticipantCreate[], jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Patches field rows and their tier moves, all or none, in the name of who writes them by hand
   * (#3286): a row's ranking, seed, odds and status are facts the feed also writes.
   */
  updateMany(write: SportEventParticipantFieldUpdates, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /** Removes a field row with its overrides, valuation, standing and rounds (#3499). The caller guards picks. */
  delete(id: string, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Removes field rows as `delete` does, their overrides with them, all or none, with the follow-up
   * jobs (10h.2d). The caller guards picks and match sides, and keeps a row a standing override
   * holds (`rowsHeldByOverrides`, #3499): only closed overrides go with a row it drops.
   */
  deleteMany(ids: readonly string[], jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Every row of the event, team and player rows alike, with its status and the team row a player
   * row points at (#2025), in one read: what an event's player rows are written against.
   */
  findRowLinks(sportEventId: string): Promise<FieldRowLink[]>;
  /**
   * Writes an event's player rows (#2025) with the follow-up jobs: new rows on their team rows, rows
   * moved onto a team row and made ACTIVE (one statement per team row), and rows WITHDRAWN. One
   * statement per kind of change, in the caller's unit of work.
   */
  writePlayerRows(write: PlayerRowsWrite, jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * The event's team rows (#2025: no player row), in one read. Called by: a field sync that
   * withdraws a team the feed left out; and a bracket's release checks (`SportEventBracketService`),
   * for which rows are in the field and in no match.
   * Don't use for: a seated event's seeds, which are its seats' (`findBySportEvent`); reporting the teams the feed left out by name and feed id
   * (`findTeamRowsWithFeedIds`), or only named participants' rows (`findRowsOfParticipants`).
   */
  findTeamRows(sportEventId: string): Promise<FedFieldRow[]>;
  /**
   * The event's team rows as `findTeamRows`, each with its team's name and feed id at the provider
   * (null where it has none), in one read and one of the teams' ids: a field that reports the teams the feed left out.
   * Don't use for: a withdraw, which needs only the rows (`findTeamRows`).
   */
  findTeamRowsWithFeedIds(sportEventId: string, providerCode: ProviderCode): Promise<FedFieldRow[]>;
  /**
   * The event's rows of these participants, in one read.
   * Don't use for: every team row (`findTeamRows`).
   */
  findRowsOfParticipants(sportEventId: string, participantIds: readonly string[]): Promise<FedFieldRow[]>;
  /**
   * Writes a provider's field onto the event (#1183) with the follow-up jobs: the new rows, each
   * changed row's values and the rows WITHDRAWN, in the caller's unit of work. Answers each new
   * row's id by its participant. A write with no row writes the jobs alone.
   */
  writeFedField(write: FedFieldWrite, jobs: readonly BackgroundJobRequest[]): Promise<Map<string, string>>;
}

/** A field row as a field sync reads it; `team` only where the read names the team. */
export interface FedFieldRow {
  id: string;
  participantId: string;
  status: SportEventParticipantStatus;
  ranking: number | null;
  oddsToWin: number | null;
  seedNumber: number | null;
  team?: { name: string; externalId: string | null };
}

/**
 * The values a field sync writes on a row: only those the feed states and the row's standing
 * overrides let through (#2356, #3286); a value left out stays as the row holds it.
 */
export interface FedFieldValues {
  status?: SportEventParticipantStatus;
  ranking?: number;
  oddsToWin?: number;
  seedNumber?: number;
}

/** `SportEventParticipantRepository.writeFedField`'s write. */
export interface FedFieldWrite {
  sportEventId: string;
  /** The feed writes the rows' ranking, seed, odds and status, and what that did to the overrides it met (#3286), in the same transaction. */
  enterableFacts: FedFieldFactsWrite;
  created: ReadonlyArray<{ participantId: string; values: FedFieldValues }>;
  updated: ReadonlyArray<{ id: string; values: FedFieldValues }>;
  withdrawn: readonly string[];
}

/** The pick sheet a read is of: an event's rows of one set kind, valued in one slot's set. */
export interface PickSheetScope {
  sportEventId: string;
  setKind: TierSetKind;
  /** The slot whose set values the rows; null when the event holds no set, so no row has a valuation. */
  sportEventSlotId: string | null;
  /** The number of picks whose prices the rows show (`pricedRosterSizeOf`, #4428); null for a contest that picks without prices, whose rows show none. */
  rosterSize: number | null;
}

/** Which rows `findPickSheetRows` reads: the named rows of one pick sheet. */
export interface PickSheetRowsQuery extends PickSheetScope {
  ids: readonly string[];
}

/** Which rows `findCheapestOpenRows` reads: one pick sheet's cheapest rows still open to an entry. */
export interface CheapestOpenRowsQuery extends PickSheetScope {
  /** The entry's own picks' rows, never offered back to it. */
  excludingIds: readonly string[];
  limit: number;
}

/** A row as a pick change checks it (#3973): no name, ranking or seed, only what the checks read. */
export interface PickSheetFieldRow {
  id: string;
  participantId: string;
  status: SportEventParticipantStatus;
  /** Its valuation in the asked slot's set, its price the one for the asked number of picks, or null where it has none there. */
  valuation: { sportEventSlotTierId: string | null; price: number | null } | null;
}

/** A field row as a random draw deals it (`findDrawRows`, #3973). */
export interface DrawFieldRow {
  id: string;
  participantId: string;
  status: SportEventParticipantStatus;
}

/** A row of an event as `findRowLinks` reads it: a team row has no team row id. */
export interface FieldRowLink {
  id: string;
  participantId: string;
  status: SportEventParticipantStatus;
  teamSportEventParticipantId: string | null;
}

/** An event's player row changes (`SportEventParticipantRepository.writePlayerRows`). */
export interface PlayerRowsWrite {
  sportEventId: string;
  created: ReadonlyArray<{ participantId: string; teamSportEventParticipantId: string }>;
  /** The rows each team row gains, by the team row's id. */
  moved: ReadonlyArray<{ teamSportEventParticipantId: string; ids: readonly string[] }>;
  withdrawn: readonly string[];
}

/** An event slot's own columns that say how its set was tiered and priced (`SportEventSlotTierRepository.findSetSlots`). */
export interface SportEventSetSlot {
  id: string;
  sportEventId: string;
  seasonSlotId: string;
  /** Its event's status, which the rule for the slot an event's set is kept on reads (#2248). */
  eventStatus: SportEventStatus;
  /** What its set was last tiered with; null until it first is. */
  tierSettings: SlotTierSettings | null;
  /** Its own tier size and last-tier rule (#3289); null while it follows its league's tier profile. */
  ownGroups: SlotOwnGroups | null;
  /** The budget its set's prices were last worked out from; null until it is priced. */
  salaryCap: number | null;
}

export interface SportEventSlotTierRepository {
  /**
   * Each event's slots with what each slot's set was last tiered and priced with, for each id asked
   * about (empty where none), in no order, in one read however many events.
   * Returns: the slots' own columns and their event's status; the Season slot by id.
   * Called by: `EventSetSlotReader`, which adds what the Season slots and the templates that list
   * them say.
   * Don't use for: which sets a slot holds, or the slots in play order (`EventSetSlotReader`); one
   * Season slot's event slot (`findSlotId`).
   */
  findSetSlots(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, SportEventSetSlot[]>>;
  /**
   * The event slot the event has in one Season slot (#3988), by the two ids that name it; null when
   * the event is not played in that Season slot. What a slot route checks its Season slot with.
   * Don't use for: which sets the slot holds (`EventSetSlotReader`).
   */
  findSlotId(sportEventId: string, seasonSlotId: string): Promise<string | null>;
  /**
   * The tiers of the slot's set of `setKind` (#2030), ordered by tier number.
   * Don't use for: tiers the caller can name (`findByKeys`).
   */
  findBySlot(sportEventSlotId: string, setKind: TierSetKind): Promise<SportEventSlotTier[]>;
  /**
   * The tiers with these keys in the slot's set of `setKind`, ordered by tier number: the tiers a
   * move by hand names. A key the set has no tier for is left out; none for no keys.
   * Don't use for: the whole set (`findBySlot`).
   */
  findByKeys(sportEventSlotId: string, setKind: TierSetKind, tierKeys: readonly string[]): Promise<SportEventSlotTier[]>;
  /**
   * Several slots' tiers of their sets of `setKind` in one read (#1201), each slot's ordered by tier number.
   * Don't use for: one slot (`findBySlot`), or tiers named by key (`findByKeys`).
   */
  findBySlots(sportEventSlotIds: readonly string[], setKind: TierSetKind): Promise<SportEventSlotTier[]>;
  /** Creates the given tiers, of one slot or several, in one insert (#1253). */
  createMany(tiers: readonly SportEventSlotTierCreate[]): Promise<void>;
  /**
   * Replaces a slot's tiers with `tiers`, keyed by tierKey, and its own tier size and last-tier
   * rule with `ownGroups` (#3289; null to follow its league's tier profile), all or none.
   * Valuations on a removed tier lose their tier, which the tiering calculation then places again.
   * `existing`: the slot's tiers as the caller read them under the event's lock (`findBySlot`), so
   * they are not read again.
   */
  replace(sportEventSlotId: string, change: { existing: readonly SportEventSlotTier[]; tiers: readonly SportEventSlotTierDefinition[]; ownGroups: SlotOwnGroups | null }): Promise<void>;
  /** Valuations placed in each tier of these slots' sets of the kinds asked, with the tier's slot and set kind, in one grouped read; a tier with none is left out. */
  countValuations(sportEventSlotIds: readonly string[], setKinds: readonly TierSetKind[]): Promise<TierPlacementCount[]>;
  /**
   * How many event slots record the tier profile as the one their tier set was made with (#2044).
   * Called by: `ProfileService.delete`, for what a refused delete says.
   */
  countSlotsNamingTierProfile(platformTierProfileId: string): Promise<number>;
}

export type SportEventSlotTierDefinition = Pick<SportEventSlotTier, 'tierKey' | 'tierNumber'>;

/** How many of a slot's field one of its tiers holds. */
export interface TierPlacementCount {
  sportEventSlotId: string;
  setKind: TierSetKind;
  sportEventSlotTierId: string;
  count: number;
}

/** A tier to create, on its event slot. */
export type SportEventSlotTierCreate = SportEventSlotTierDefinition & { sportEventSlotId: string };

export interface TierAssignment {
  sportEventParticipantId: string;
  /** Null for a place beyond a capped last tier (#1844): ordered, but in no tier and not pickable. */
  sportEventSlotTierId: string | null;
  tierOrderIndex: number;
  source: ValuationSource;
}

/** A field row's price for budget contests of one number of picks (#4428). */
export interface RosterSizePrice {
  sportEventParticipantId: string;
  rosterSize: number;
  price: number;
}

/** A slot's prices asked for: those of budget contests of one number of picks (`findSlotPrices`). */
export interface SlotPriceAsk {
  sportEventSlotId: string;
  rosterSize: number;
}

/** A field row's price in a slot and for a number of picks asked about (`findSlotPrices`). */
export interface SlotPrice extends SlotPriceAsk {
  sportEventParticipantId: string;
  price: number;
}

/**
 * A root admin's hand placement of a field row in a tier (#3287): its tier and its place there. It
 * writes no source: the source columns keep the calculation's basis, and the hand placement is the
 * `AdminOverride` the service opens beside it.
 */
export type HandTierPlacement = Omit<TierAssignment, 'source' | 'sportEventSlotTierId'> & { sportEventSlotTierId: string };

/** A valuation's tier, by its key: null for none. */
export interface ValuationTierKey {
  id: string;
  tierKey: string | null;
}

/** The slot a valuation write is on: its id, and its event's, which its field rows are of. */
export type ValuedSlot = Pick<SportEventTierSlot, 'id' | 'sportEventId'>;

/** A field row's valuation in a slot's set: its id, the row and its tier's key. */
export interface RowValuation extends ValuationTierKey {
  sportEventParticipantId: string;
}

/** What a picked row shows of a slot's set: its tier's number and its price for the number of picks asked about, each null where the set gives none. */
export interface PickedRowValue {
  sportEventParticipantId: string;
  tierNumber: number | null;
  price: number | null;
}

/** An event slot due a player tier set (`SportEventRepository.findPlayerSetDue`), as its build reads it. */
export interface PlayerSetDueSlot extends ValuedSlot {
  /** The event's Season slots before it in play order: a team that lost a decided match in one is out of the set. */
  earlierSeasonSlotIds: string[];
}

/** A slot's team set as a whole-Season pool reads it (`findSeasonPoolRows`). */
export interface SeasonPoolRows {
  sportLeagueSeasonId: string;
  rows: TeamSetValue[];
}

export interface SportEventSlotParticipantValuationRepository {
  /**
   * Every valuation in the slot's set of `setKind` (#2030), with or without a tier.
   * Don't use for: where a tier's order ends (`findLastPlaces`), or the rows' prices (`findSlotPrices`).
   */
  findBySlot(sportEventSlotId: string, setKind: TierSetKind): Promise<SportEventSlotParticipantValuation[]>;
  /**
   * Every valuation in several slots' sets of `setKind` in one read (#1201).
   * Don't use for: one slot (`findBySlot`).
   */
  findBySlots(sportEventSlotIds: readonly string[], setKind: TierSetKind): Promise<SportEventSlotParticipantValuation[]>;
  /**
   * Each priced row of the slots asked about, with its price for budget contests of the number of
   * picks each ask names (#4428), in one read however many asks: a budget contest's room, lineups
   * and the check that a roster fits its cap. Never a size nobody asked for. A row not priced is
   * left out; none for no asks.
   * Don't use for: an entry's own picks (`findPickValuesOfRows`), the cheapest rows still open
   * (`SportEventParticipantRepository.findCheapestOpenRows`), or whether a slot is priced
   * (`SportEventRepository.countUnpricedActiveParticipants`).
   */
  findSlotPrices(asks: readonly SlotPriceAsk[]): Promise<SlotPrice[]>;
  /**
   * The highest place held in each of these tiers by a field row other than `exceptRowIds`, by
   * tier id, in one grouped read: where a row moved into the tier by hand is placed after. A tier
   * no other row holds a place in is left out; none for no tiers.
   * Don't use for: the valuations themselves (`findBySlot`).
   */
  findLastPlaces(sportEventSlotTierIds: readonly string[], exceptRowIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /**
   * Each slot's team set as a whole-Season pool reads it (#3075), by slot, in one read however many
   * slots: which of its field rows hold a tier and which a price. A row is priced for every number
   * of picks in one write, so the fewest picks allowed answers for all. A slot id with no row is left out.
   * Returns: each row's team by participant id, and the Season the slot's event is in, whose teams
   * the pool is checked against.
   * Called by: `seasonPoolValues`, which asks the sport catalog for those Seasons' teams.
   * Don't use for: the tiers or prices themselves (`findBySlots`).
   */
  findSeasonPoolRows(sportEventSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonPoolRows>>;
  /**
   * Each valuation's tier, by its key, in one read (#3287): what a root admin override of it holds
   * now. A valuation id with no row is left out.
   */
  findTierKeys(valuationIds: readonly string[]): Promise<ValuationTierKey[]>;
  /**
   * What the slot's set of `setKind` holds of these field rows, each by its row, in one read: the
   * values a root admin's save of those rows is compared with. A row with no valuation is left out;
   * none for no rows.
   * Don't use for: the whole set (`findBySlot`), valuations known by their own ids
   * (`findTierKeys`), or the ids alone (`findIdsOfRows`).
   */
  findOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<RowValuation[]>;
  /**
   * What the slot's set of `setKind` shows of these picked rows (#4096), each by its row, in one
   * read: its tier's number, and its price for a contest of `rosterSize` picks (null for one that
   * picks without prices, which reads none), for one entry's lineup on its opened leaderboard row. A
   * row with no valuation is left out; none for no rows.
   * Don't use for: the whole set (`findBySlot`), or what a root admin's save compares (`findOfRows`).
   */
  findPickValuesOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[], rosterSize: number | null): Promise<PickedRowValue[]>;
  /**
   * The ids of these field rows' valuations in the slot's set of `setKind`, by field row, in one
   * read: what the overrides a save opens are keyed by, once the save has written each row's
   * valuation. A row with no valuation is left out; none for no rows.
   * Don't use for: what the valuations hold (`findOfRows`).
   */
  findIdsOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * A root admin's hand placements of field rows in the slot's tiers, all or none (#3287): each
   * row's tier and place, its source left as the calculation wrote it. Prices are untouched.
   */
  assignTiers(slot: ValuedSlot, placements: readonly HandTierPlacement[]): Promise<void>;
  /**
   * The tiering calculation's placements, and on the slot the profile they were tiered with and how
   * the field was filled, all or none (#1844, #2044), with what the calculation does to the overrides it
   * met (`write.overrideEffects`, #3287) in the same transaction. A row an override was ever kept
   * on is written in place, so the override's key holds. Prices are untouched.
   */
  assignSlotTiers(input: {
    slot: ValuedSlot;
    tierSettings: SlotTierSettings;
    assignments: readonly TierAssignment[];
    write: CalculatedFactsWrite;
  }): Promise<void>;
  /**
   * The pricing calculation's prices of these field rows, for every number of picks, in place of
   * the ones they held, and on the slot the budget they were worked out from, all or none (#93,
   * #4428). `source` is what put the field in the order they were priced in. Writes nothing when
   * the slot and the rows already hold exactly these, and says so. A fixed number of statements
   * however many rows and sizes. Tiers, and rows not named, are untouched.
   * Called by: `SportEventTierService`, under the event's lock.
   */
  replaceSlotPrices(input: {
    slot: ValuedSlot;
    salaryCap: number;
    source: ValuationSource;
    prices: readonly RosterSizePrice[];
  }): Promise<'MADE' | 'UNCHANGED'>;
}

/** A player row a player tier set places (#2030): the row, its player, and the team row it is on. */
export interface PlayerSetRow {
  sportEventParticipantId: string;
  participantId: string;
  teamSportEventParticipantId: string;
}

/** One place in a player set as it is written: its row, its tier by number (null beyond a capped last tier) and its order. */
export interface PlayerSetPlacement {
  sportEventParticipantId: string;
  tierNumber: number | null;
  tierOrderIndex: number;
  source: ValuationSource;
}

/**
 * A slot's player (PLAYER) tier set (#2030): its tiers and the player rows' valuations in it, the
 * one reader and writer of that set. A set is written once, whole, and kept as it is.
 */
export interface PlayerTierSetRepository {
  /**
   * Which of these event slots hold a player set already, for a contest that picks from one. One read, however many.
   * Don't use for: finding the slots due a set. Use `SportEventRepository.findPlayerSetDue`.
   */
  findBuiltSlotIds(sportEventSlotIds: readonly string[]): Promise<Set<string>>;
  /** The event's ACTIVE player rows, in no set order. One read, however many. */
  findActivePlayerRows(sportEventId: string): Promise<PlayerSetRow[]>;
  /**
   * Writes a slot's player set, its tiers and each placed row's valuation, and `jobs`, what follows
   * the set being built (#3921), all or none. False, and nothing written, when the slot holds one
   * already: a set is never written twice.
   */
  writeSet(input: { slot: ValuedSlot; tiers: readonly SportEventSlotTierDefinition[]; placements: readonly PlayerSetPlacement[]; jobs: readonly BackgroundJobRequest[] }): Promise<boolean>;
}

/** Which participant a result row names: its id, or a feed id one of its provider mappings holds. Never a name (#2114). */
export interface ParticipantMatchQuery {
  id?: string;
  externalId?: string;
}


// --- Sport league overview (#1847) ---------------------------------------------

/** A sport league's own row as the overview reads it, before its providers' rows. */
export interface SportLeagueOverviewRow extends Pick<SportLeagueSyncRows, 'syncs'> {
  id: string;
  name: string;
  timeZone: string;
  isActive: boolean;
  sport: Sport;
  sportUrlSegment: string;
  sportDisplayOrder: number;
  /** Its current Season's span (#2003); null while it has no current Season. */
  currentSeasonSpan: SeasonSpan | null;
}

/** The earliest start of one precision among a sport league's Season slots still to come. */
export interface SportLeagueSlotStart {
  sportLeagueId: string;
  startsAt: Date;
  startsAtPrecision: StartPrecision;
}

/** One sport league as the overview reads it. */
export interface SportLeagueOverviewLeague {
  id: string;
  sport: Sport;
  /** Its sport's URL segment (#2042). */
  sportUrlSegment: string;
  /** Its sport's display order (#2042). */
  sportDisplayOrder: number;
  name: string;
  syncProviderCode: ProviderCode | null;
  /** That provider's name (#1999). */
  syncProviderName: string | null;
  /** The provider mapping each synced kind reads (#3288), as `syncProviderOf` takes them. */
  syncProviders: readonly SportLeagueSyncKindProvider[];
  /** Whether its roster sync runs, by the condition its Syncs card reads (#3478). */
  syncsRoster: boolean;
  /** Whether its box score sync runs, by the condition its Syncs card reads (#3478). */
  readsBoxScores: boolean;
  isActive: boolean;
}

/**
 * A sync of a sport league that failed and has not completed since (#2092): its OPEN SYNC_FAILED
 * finding, with the latest run that failed while the sync history still keeps it.
 */
export interface SportLeagueFailedSync {
  sportLeagueId: string;
  syncKind: ProviderSyncKind;
  /** When a run last failed: the finding's last sighting. */
  lastFailedAt: Date;
  /** That run, with its error when it has one; null once the history has cleared it. */
  run: { id: string; errorMessage: string | null } | null;
}

/** A DRAFT event whose latest automatic release check held it. */
export interface SportLeagueHeldEvent {
  id: string;
  sportLeagueId: string;
  /** Its shown name (#2314, `eventNameOf`): its stored name, or a week event's parts. */
  name: string | null;
  weekName: EventWeekName | null;
  checkedAt: Date;
  failedChecks: ReleaseCheckKey[];
}


/** Everything the overview is computed from, read in a fixed number of grouped queries. */
export interface SportLeagueOverviewFacts {
  /** In the platform's sport league order (#3222): the overview lists them as read. */
  leagues: SportLeagueOverviewLeague[];
  /** The sport leagues with any sync run kept: one with none has not synced yet. */
  leaguesWithSyncRuns: Set<string>;
  /** Every sport league's failed syncs (#2092): the Sync chip and the ERROR health read them. */
  failedSyncs: SportLeagueFailedSync[];
  heldEvents: SportLeagueHeldEvent[];
  /** Every event, cancelled ones too, per sport league. */
  eventCounts: Map<string, number>;
  /** Each sport league's current Season's span (#2003); a league with no current Season has no entry. */
  currentSeasonSpans: Map<string, SeasonSpan>;
  /**
   * Each sport league's next start (#2977): the earliest start among its Season slots still to
   * come, a synced slot SCHEDULED whose posted start is after `now` and a test slot by its event
   * not yet started and not cancelled; absent when none. With its precision (#3599): a day-only
   * start is its day's 00:00 UTC, never a time.
   */
  nextEventStarts: Map<string, StartWithPrecision>;
  /**
   * Each sport league's OPEN sync findings, per severity (#1999); a league with none has no entry.
   * A failed sync whose run is kept is left out, since the Sync chip lists it with its run.
   */
  openFindings: ProviderSyncFindingOpenCount[];
}

// --- League page (#1865) ---------------------------------------------------------

/** The sport league a League page read is about, with what decides its syncs and releases. */
/** A sync kind's provider mapping as the League page reads it (#3288): with its provider league as the Syncs card names and edits it. */
export interface SportLeaguePageMapping extends SportLeagueProviderMapping {
  syncProvider: SportLeagueSyncProvider;
  /**
   * The provider this mapping names, read with the league (#3383): whether it is switched on with
   * its webhooks, which with its secret set here says its live scores follow the webhook.
   */
  syncProviderSwitch: Pick<ProviderSettings, 'code' | 'isEnabled' | 'webhooksEnabled'>;
}

export interface SportLeaguePageLeague {
  id: string;
  sport: Sport;
  isActive: boolean;
  /** The IANA time zone its calendar reads a day-only start's day in (#3097). */
  timeZone: string;
  /** The provider mapping each synced kind reads (#3288), with its provider league as the Syncs card names it (#3282). */
  syncProviders: readonly SportLeagueSyncKindProvider<SportLeaguePageMapping>[];
  autoReleaseDaysBeforeStart: number | null;
}

/** `SportLeaguePageLeague` as the sport catalog holds it: the tier profile and each sync's mapping by id (`SportLeagueRepository.findPageLeague`). */
export interface SportLeaguePageLeagueRow extends Omit<SportLeaguePageLeague, 'syncProviders'> {
  platformTierProfileId: string;
  syncs: SportLeagueSyncRows['syncs'];
}

/** A sync run as the League page reads it. */
export interface SportLeaguePageRun {
  id: string;
  kind: ProviderSyncKind;
  status: ProviderSyncRunStatus;
  createdAt: Date;
  startedAt: Date | null;
  outcomeCode: ProviderSyncRunOutcomeCode | null;
  errorMessage: string | null;
  changedCount: number | null;
}

/** What the Syncs card is computed from. */
export interface SportLeagueSyncFacts {
  league: SportLeaguePageLeague;
  /** The league's latest run of each kind. */
  latestRuns: SportLeaguePageRun[];
  /** Whether its selected provider mapping names any position codes, so the roster sync runs for it (#2025). */
  syncsRoster: boolean;
  /** Whether it offers a contest picking players, so the box score sync runs for it (#2026). */
  readsBoxScores: boolean;
}

/** One event of the league as its Events grid reads it. */
export interface SportLeaguePageEvent {
  id: string;
  /** Its shown name (#2314, `eventNameOf`): its stored name, or a week event's parts. */
  name: string | null;
  weekName: EventWeekName | null;
  sportLeagueSeasonId: string;
  startDate: Date;
  endDate: Date | null;
  status: SportEventStatus;
  /** A test event, on a test slot (#2004); every other event is one the league's sync keeps. */
  isTestData: boolean;
  /** Its Season slots' timing, which its next slot to start is judged from (#2049). */
  slots: SeasonSlotStartTiming[];
  /** The provider each kind it takes is synced from (`SportEventSyncDetail.kindSyncProviders`): whether a test slot's start is fed (#3706). */
  kindSyncProviders: EventKindSyncProvider[];
  releasedAt: Date | null;
  lastReleaseCheck: AutoReleaseCheck | null;
}

/** An event's Season slots' start timing and the time zone they are judged in (`findSlotStartTiming`). */
export interface EventSlotStartTiming {
  /** Its sport league's IANA time zone (never an office league's). */
  timeZone: string;
  slots: SeasonSlotStartTiming[];
  /** The syncs its league's provider runs for it, which say whether a feed or the clock starts its slots. */
  kindSyncProviders: SportEventSyncDetail['kindSyncProviders'];
}

/** What the Events grid is computed from, in a fixed number of grouped reads. */
export interface SportLeagueEventFacts {
  league: SportLeaguePageLeague;
  events: SportLeaguePageEvent[];
  /** Field rows per event; absent while none. */
  fieldSizes: Map<string, number>;
  /** Each event's latest run of each kind. */
  latestRunsByEvent: Map<string, SportLeaguePageRun[]>;
}

/** The provider's id a page shows for a participant, and when its feed last sent it. */
export interface ShownProviderId {
  externalId: string;
  lastSeenAt: Date | null;
}

/** One participant of the league with its provider mapping in the league, if any. */
export interface SportLeaguePageParticipant {
  participant: {
    id: string;
    name: string;
    participantType: ParticipantType;
    shortName: string | null;
    nationality: string | null;
    abbreviation: string | null;
    ranking: number | null;
    createdAt: Date;
  };
  mapping: ShownProviderId | null;
  /** A player's roster row in the league's current Season (#2025); null for a team and a player on none. */
  roster: SportLeaguePageRosterRow | null;
}

/** A player's team and position in a Season, from their roster row. */
export interface SportLeaguePageRosterRow {
  teamId: string;
  teamName: string;
  positionCode: string;
  lastSeenAt: Date;
  /** The player's stored rating (#2028); null until rated. */
  rating: number | null;
  /** The Season slot the rating is as of; null before any slot completed, or until rated. */
  ratingAsOf: RatingAsOfSlot | null;
}

/** The Season slot a rating is as of (#2028), as a screen names it (`slotLabel`). */
export interface RatingAsOfSlot {
  seasonSlotId: string;
  /** The league's proper name for the slot, or a test slot's label; null: screens use the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
}

/** One field row of an event as its Event page reads it (#1889). */
export interface SportEventPageFieldRow {
  id: string;
  status: SportEventParticipantStatus;
  oddsToWin: number | null;
  seedNumber: number | null;
  ranking: number | null;
  name: string;
  /** Its participant's latest provider mapping in the event's sport league, if any. */
  mapping: ShownProviderId | null;
}

/**
 * A player row of an event's field (#2025): the player, the team row they are on and their
 * position in the event's Season, from the roster row. Team and position are read from the rows,
 * never kept on the field row.
 */
export interface SportEventPlayerFieldRow {
  sportEventParticipantId: string;
  participantId: string;
  name: string;
  status: SportEventParticipantStatus;
  teamSportEventParticipantId: string;
  teamName: string;
  /** The player's position's code in the league; null when the Season's roster no longer lists them. */
  positionCode: string | null;
  /**
   * The player's tier in the player set of the slot the read asked for (#2054); null when the read
   * named no slot, the slot holds no player set, or the set placed the player in no tier.
   */
  tierNumber: number | null;
}

/** What the Event page's header and sync rows are computed from, in a fixed number of reads. */
export interface SportEventPageFacts {
  league: SportLeaguePageLeague;
  /** The values the league's tier profile orders a field by, first deciding (#2160). */
  tierSources: FieldOrderBasis[];
  event: SportLeaguePageEvent;
  /** The event's latest run of each kind. */
  latestRuns: SportLeaguePageRun[];
  field: SportEventPageFieldRow[];
  /**
   * The address of the active event page that offers the event's series; the first by
   * the pages' display order when more than one does. Null when none does.
   */
  eventPagePath: string | null;
}


/** A profile write: its code, name and values. */
export type PlatformTierProfileWrite = Pick<PlatformTierProfile, 'code' | 'name' | 'description'> & TierProfileValues;

/** Which of a profile's unique keys another profile of the kind already holds. */
export type ProfileTaken = 'codeTaken' | 'nameTaken';

/** What a delete of a profile did: gone, kept because a row still names it, or no such profile. */
export type ProfileDeletion = 'DELETED' | 'IN_USE' | 'NOT_FOUND';

/**
 * A profile kind's operation set (#1844): platform-level definitions each sport league names one
 * of. Reference data, a handful of rows, never paged.
 */
export interface ProfileRepository<TProfile, TWrite> {
  /**
   * Every profile, by name.
   * Don't use for: one profile (`findById`), or the one a sport league names (`findBySportLeague`).
   */
  findAll(): Promise<TProfile[]>;
  /**
   * One profile of this kind by id: a tier profile a sport league names, for tier
   * set-up and the root admin's sport league edit. Don't use for: the profile a sport league names
   * when only the league is known (`findBySportLeague`).
   */
  findById(id: string): Promise<TProfile | null>;
  /**
   * The profile the sport league names. Null when no such sport league exists.
   * Don't use for: a profile known by id (`findById`).
   */
  findBySportLeague(sportLeagueId: string): Promise<TProfile | null>;
  /**
   * The new profile, or which unique index refused it: `'codeTaken'` or `'nameTaken'` when another
   * profile of the kind has the code or the name.
   */
  create(input: TWrite): Promise<TProfile | ProfileTaken>;
  /**
   * Deletes the profile unless a sport league or an event slot's tier set names it (#2044); the
   * foreign keys decide, so one named meanwhile is refused too. How many name it is their owners'
   * answer (`SportLeagueRepository.countNamingTierProfiles`).
   */
  deleteUnlessUsed(id: string): Promise<ProfileDeletion>;
}

export interface PlatformTierProfileRepository extends ProfileRepository<PlatformTierProfile, PlatformTierProfileWrite> {
  /**
   * These tier profiles' layouts, in no order, in one read however many; an unknown id is left out,
   * and no ids read nothing. Remembered for the request.
   * Returns: each profile's id, its type, its sizes or ranges; not its name or what it orders a field by.
   * Called by: `EventSetSlotReader.findShownTierSlots`, for the profiles its slots were tiered with.
   * Don't use for: one profile (`findById`), or a league's own (`findBySportLeague`).
   */
  findLayoutsByIds(ids: readonly string[]): Promise<TierProfileLayout[]>;
  /**
   * The values this tier profile orders a field by, first deciding (#2160). Null for no such profile.
   * Called by: `SportLeaguePageReader`, for the Event page's tier order.
   * Don't use for: the profile's tiers or settings (`findById`).
   */
  findSources(id: string): Promise<FieldOrderBasis[] | null>;
}

/** A customer contest on one sport event, with its league named by id: what the league is called is the leagues'. */
export type SportEventContestRow = Omit<SportEventContest, 'league'> & { leagueId: string };

/** The customer contests on one sport event (#1889), for the root admin's Event page. */
export interface SportEventContestReader {
  /**
   * Every contest on the event, across every league, newest first; two reads however many contests and entries.
   * Called by: `SportEventContestService.listContests`.
   * Don't use for: what a results write must settle or tell (`ContestRepository`'s reads by event).
   */
  findContests(sportEventId: string): Promise<SportEventContestRow[]>;
  /**
   * Which of these Season slots an open or live contest covers. One read; none for no slots.
   * Called by: `UpcomingStartsReader`.
   * Don't use for: the contests themselves (`findContests`).
   */
  findSlotsUnderContest(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * Every open or live contest covering one of these Season slots, by its id, with every slot it
   * covers. One read; none for no slots.
   * Called by: `SyncDueWorkReader`, for the slots a contest plays before one with no start.
   * Don't use for: only whether a contest covers a slot (`findSlotsUnderContest`).
   */
  findSlotsOfContestsCovering(seasonSlotIds: readonly string[]): Promise<Array<{ contestId: string; seasonSlotIds: string[] }>>;
  /**
   * How many contests of any status cover a slot the event is played in, each once. One count.
   * Called by: the event's and the test slot's deletes, which refuse while there is one; the event's
   * admin summary; the consequence of a slot's start or a week's poll entered by hand.
   * Don't use for: contests of some statuses (`ContestRepository.countOnEvent`), or every slot of a
   * league (`findContestIdsOnSlots`).
   */
  countAllOnEvent(sportEventId: string): Promise<number>;
  /**
   * The contests of any status covering each of these Season slots, by their ids; a slot under none
   * is left out. One read; none for no slots.
   * Called by: `SportLeaguePageService.listSeasons`, which counts each event's contests once however
   * many of its slots one covers.
   * Don't use for: one event (`countAllOnEvent`), or only open and live contests (`findSlotsUnderContest`).
   */
  findContestIdsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
  /**
   * How many picks of contest entries name this field row. One count.
   * Called by: `SportEventParticipantService`, which keeps a picked row from being removed.
   * Don't use for: several rows (`findPickedRowIds`).
   */
  countPicksOfRow(sportEventParticipantId: string): Promise<number>;
  /**
   * Which of these field rows a contest entry has picked. One read; none for no rows.
   * Called by: `SportEventParticipantService`, for the rows its seats would drop.
   * Don't use for: what each entry picked (`ContestEntryPickRepository`).
   */
  findPickedRowIds(sportEventParticipantIds: readonly string[]): Promise<string[]>;
}

// --- Seasons (#2003) -----------------------------------------------------------------

/** A Season as the events sync reads it: with the provider's id for it, or null when it has none. */
export interface SyncableSportLeagueSeason extends SportLeagueSeason {
  providerSeasonId: string | null;
}

/**
 * A Season competition whose first game the first-game read (#2142, slice 26.4) still looks for:
 * its Season's provider id and start, which the read asks forward from, and its Week 1 Season slot,
 * the subject of its FIRST_GAME_NOT_FOUND finding.
 */
export interface FirstGameCompetition {
  sportLeagueSeasonCompetitionId: string;
  sportLeagueSeasonId: string;
  providerSeasonId: string;
  seasonStartsAt: Date;
  weekOneSeasonSlotId: string;
}

/** One league's current Season and the Seasons the current-Season rule chooses from. */
export interface SportLeagueCurrentSeasonFacts {
  sportLeagueId: string;
  currentSeasonId: string | null;
  seasons: CurrentSeasonCandidate[];
}

/** A Season slot as coverage resolution reads it (#2014); its place comes from the template's slot. */
/** A Season slot of its league's current Season, with its competition (#2020). The event on it is asked of the events owner (`SlotPlayReader`). */
export interface CurrentSeasonSlotRow extends SeasonSlotInSeason {
  /** The Season competition it is in. */
  seasonCompetitionId: string;
}

export interface CoverableSeasonSlotRow {
  id: string;
  slotDefinitionId: string;
  seasonCompetitionId: string;
  isTestData: boolean;
  /** Its status and lock, which a new contest's window on it runs on (#2639, #3078). */
  status: SeasonSlotStatus;
  locksAt: Date | null;
  /** Its first game's start, which orders slots of one definition (`CoverableSeasonSlot`, #2855). */
  startsAt: Date | null;
  /** Its test label (QA only, #2696), which names it beside its definition on Change event's list (#3960); null for a real slot. */
  label: string | null;
}

/**
 * A Season's schedule state (#2644) as a root admin's entry reads it: the Season's name and state,
 * and how many of its real slots have not finished (neither completed nor cancelled). `season` is
 * null when the league has no such Season.
 */
export interface SeasonScheduleStateFacts {
  season: {
    name: string;
    scheduleState: SeasonScheduleState | null;
    /** Its real slots (test slots left out) that are neither completed nor cancelled. */
    unfinishedSlotCount: number;
  } | null;
}

/**
 * One write of a Season's schedule state (#2644), by its one owner (`SeasonScheduleStateService`):
 * who writes it, when, and what the write does to the standing override of the value (a feed's
 * write only). Null clears it: a removed fill.
 */
export interface SeasonScheduleStateWrite {
  sportLeagueSeasonId: string;
  scheduleState: SeasonScheduleState | null;
  enterableFacts: EnterableFactsWrite;
}

/** A Season slot as a listed contest shows it: its status and times, the event playing it, and where it sits in the Season's play. */
export interface ListedSeasonSlot extends Pick<SportLeagueSeasonSlot, 'id' | 'status' | 'startsAt' | 'locksAt' | 'isTestData' | 'key' | 'slotKind' | 'weekNumber'> {
  /** Null while no event plays the slot. */
  sportEventId: string | null;
  sportLeagueCompetitionId: string;
  competitionCode: string;
  competitionOrderIndex: number;
  phase: LeaguePhase;
}

export interface SportLeagueSeasonRepository {
  /**
   * The Season slots with these ids, in no order, each once however often it is named (#4146): the
   * weeks a league's listed contests cover, which cover the same ones many times over. One read, the
   * event of each slot joined.
   * Called by: `ContestRepository.findCurrentByLeague`.
   * Don't use for: one contest's covered slots, which are read with it.
   */
  findListedSlots(seasonSlotIds: readonly string[]): Promise<ListedSeasonSlot[]>;
  /**
   * The span of a Season's date windows its league mapping places games by (#2155): from the earliest
   * start to the latest end of the windows of the Season's real slots a date-window mapping of that
   * league mapping places; null while none has a window. The Season is named by the provider's own id
   * for it. One read. Called by: `ProviderSeasonScheduleReader`, asking a provider whose feed names no
   * place for those games for the Season's slate.
   * Don't use for: one slot's window (`findSlotWindowTarget`).
   */
  findDateWindowSpan(sportLeagueProviderMappingId: string, providerSeasonId: string): Promise<ProviderDateSpan | null>;
  /**
   * The provider league the events sync of the Season's sport league reads (#3288); null when the
   * league's events are not synced or there is no such Season. One read.
   * Called by: `LeaguePollSizes.ofSeason`, for a caller that holds a Season and not its league.
   * Don't use for: several leagues at once (`SportLeagueRepository.findEventsProviderLeagueIds`).
   */
  findEventsProviderLeagueIdOfSeason(sportLeagueSeasonId: string): Promise<string | null>;
  /**
   * A Season's schedule state and its unfinished real slots (#2644); null for an unknown league.
   * A fixed number of reads.
   */
  findScheduleStateFacts(sportLeagueId: string, sportLeagueSeasonId: string): Promise<SeasonScheduleStateFacts | null>;
  /** The schedule state of each of these Seasons, by id (#2644): one read, however many; an unknown id is left out. */
  findScheduleStates(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, SeasonScheduleState | null>>;
  /**
   * The one write of a Season's schedule state (#2644): the column, the override effects of a feed's
   * write, the Season's open SEASON_SCHEDULE_NOT_COMPLETE finding once it is complete, and `jobs`,
   * in the caller's unit of work. Called by: `SeasonScheduleStateService`.
   */
  writeScheduleState(write: SeasonScheduleStateWrite, jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /** The Season's sport league and the kind of participant it holds; null when no such Season exists. */
  findLeagueOfSeason(sportLeagueSeasonId: string): Promise<{ sportLeagueId: string; participantType: ParticipantType } | null>;
  /**
   * Every Season of the league, earliest first, each with its id at the provider mapping: what the
   * events sync of a league reads to choose the Seasons it syncs and to judge whether its last has
   * ended.
   * Don't use for: one Season the caller can name (`findSeasonForSync`).
   */
  findForSync(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<SyncableSportLeagueSeason[]>;
  /**
   * One Season of the league with its id at the provider mapping: what a sync, an upload or a
   * document read of that Season asks the provider by. Null for a Season that is not the league's.
   * Don't use for: a league's Seasons together (`findForSync`).
   */
  findSeasonForSync(season: { sportLeagueId: string; sportLeagueSeasonId: string }, sportLeagueProviderMappingId: string): Promise<SyncableSportLeagueSeason | null>;
  /**
   * The league's Season competitions whose first game is still to be read (#2142, slice 26.4): of
   * its current Season and the one before it (the Seasons a rating window reads), each with a slot
   * definition the provider mapping matches by CALENDAR_WEEK, no first game yet, and an id at the
   * mapping for its Season. Two reads, however many.
   */
  findCompetitionsAwaitingFirstGame(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<FirstGameCompetition[]>;
  /** Writes a Season competition's first game, once: false when one was already written. */
  recordFirstGame(sportLeagueSeasonCompetitionId: string, firstGameAt: Date): Promise<boolean>;
  /**
   * Every league's current Season and its Seasons, in a fixed number of reads however many leagues
   * and Seasons. Whether the sync has made an event in a Season is answered only for Seasons that
   * start after `now`, the only ones `currentSeasonOf` reads it for (#3752); every other Season
   * answers false without its events being read.
   * Due: every league, once a day: the nightly current-Season recompute chooses each one's current Season again.
   * Don't use for: one league (`findCurrentSeasonFactsOfLeague`).
   */
  findCurrentSeasonFacts(now: Date): Promise<SportLeagueCurrentSeasonFacts[]>;
  /**
   * One league's current Season and its Seasons, answered as `findCurrentSeasonFacts` answers them at `now`; null when there is no such league.
   * Don't use for: the nightly pass over every league (`findCurrentSeasonFacts`).
   */
  findCurrentSeasonFactsOfLeague(sportLeagueId: string, now: Date): Promise<SportLeagueCurrentSeasonFacts | null>;
  /**
   * What a root admin's next Season (#1995) is checked and proposed from: the league's selected
   * provider mapping and its Seasons, latest first, each with its id at that mapping. Null for an
   * unknown league. A fixed number of reads.
   * Called by: `SeasonAdminService`, which asks the mapping's provider how its syncs start.
   * Don't use for: which Season is current (`findCurrentSeasonFactsOfLeague`).
   */
  findNextSeasonFacts(sportLeagueId: string): Promise<NextSeasonFacts | null>;
  /**
   * Adds a league's next Season (#1995) in the caller's unit of work: the Season, its id at the selected
   * provider mapping, a phase per phase definition, a competition per competition definition, a
   * Season slot per slot definition the mapping does not place by NAME_PATTERN (the sync makes
   * those on a name match), their bracket seats and play-in links, the league's new current
   * Season when it moved, and `jobs`; the league's open NEXT_SEASON_MISSING finding resolves in it
   * (#3303). A fixed number of statements however many definitions.
   */
  createNextSeason(input: NextSeasonCreate, jobs: readonly BackgroundJobRequest[]): Promise<NextSeasonCreateOutcome>;
  /**
   * What a root admin's id for a Season at one of the league's provider leagues (#2596) is checked
   * against: the Season, the league's mapping to that provider league, the Season's id there
   * already, and the Season that holds `providerSeasonId` there. Null for an unknown league. A fixed
   * number of reads.
   */
  findSeasonProviderIdFacts(input: SeasonProviderIdLookup): Promise<SeasonProviderIdFacts | null>;
  /** Writes a Season's id at one of the league's provider mappings (#2596), once. */
  addSeasonProviderId(input: SeasonProviderIdAdd): Promise<SeasonProviderIdAddOutcome>;
  /**
   * The Seasons the provider league names `providerSeasonId`, of leagues whose sync of `kind` reads
   * a mapping to it (#3288), by Season id; empty when no syncing league has that Season id. One read.
   * Called by: `ProviderDocumentService`, for the Seasons a document is for.
   * Don't use for: one league's Season by our id (`findSeasonForSync`).
   */
  findNamedAtProviderLeague(providerLeagueId: string, kind: ProviderSyncKind, providerSeasonId: string): Promise<SeasonNamedAtProvider[]>;
  /**
   * Adds each of these of the league's Seasons' ids where the Season has none at the mapping yet,
   * in one write, and answers how many it added: an id a root admin gave it there stays.
   * Called by: `ProviderIdentityMappingService`.
   * Don't use for: a root admin's id for one Season, which is checked first (`addSeasonProviderId`).
   */
  addMissingProviderIds(sportLeagueId: string, rows: readonly SeasonProviderIdRow[]): Promise<number>;
  /** Points each league named at its new current Season, in one transaction. */
  setCurrentSeasons(changes: ReadonlyArray<{ sportLeagueId: string; currentSeasonId: string | null }>): Promise<void>;
  /**
   * The sport league a Season slot is in and whether it is a test slot, or null for an unknown id
   * (#2004). Called by: deleting a test slot (`SportLeagueService.deleteTestSlot`), which refuses
   * another league's slot and a real one.
   * Don't use for: what a slot is called (`findSlotNames`), or the event on it (`SlotPlayReader.findEventIdOnSlot`).
   */
  findTestSlotFacts(seasonSlotId: string): Promise<TestSlotFacts | null>;
  /**
   * The Season's slots that play any of the definitions, each with its competition and whether it is
   * a test slot (#2014): what a new contest's coverage is resolved from, beside the event on each
   * (`SeasonSlotEventsReader`, which calls this). One read.
   */
  findCoverableSlots(sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]): Promise<CoverableSeasonSlotRow[]>;
  /**
   * The Season slots playing any of the definitions in each one's sport league's current Season,
   * each with its Season and competition (#2020): what a league's offerings are resolved from,
   * beside the event on each (`SeasonSlotEventsReader`, which calls this). One read, however many
   * leagues and definitions.
   * Don't use for: what a default setup has coming up in a window of dates
   * (`findDefaultListedSlotsStartingBetween`), or one named Season's slots (`findCoverableSlots`).
   */
  findCurrentSeasonSlots(slotDefinitionIds: readonly string[]): Promise<CurrentSeasonSlotRow[]>;
  /**
   * Each of these Season competitions' first week slot that an active setup lists and that is not
   * cancelled (#2020, #3955), the lowest by week number then key: the week a
   * set of weeks must hold for the commissioner notices to tell of it. One read; a competition with
   * no such week answers none. Don't use for: the slots an offering is built on
   * (`findCurrentSeasonSlots`).
   */
  findFirstSetUpWeekSlotIds(seasonCompetitionIds: readonly string[]): Promise<string[]>;
  /**
   * The current Season slots an active default setup lists that start after `after` and by `by`
   * (#3955), every sport league's: where the commissioner notices sweep finds which default setups
   * have something coming up. One read. Don't use for: a league that hears about only its favorite
   * sport leagues (`findDefaultListedSlotsOfSportLeaguesStartingBetween`), the slots an offering is
   * built on (`findCurrentSeasonSlots`).
   * Due: the commissioner notices tell of a set once it starts within their two weeks.
   */
  findDefaultListedSlotsStartingBetween(after: Date, by: Date): Promise<CurrentSeasonSlotRow[]>;
  /**
   * The same slots as `findDefaultListedSlotsStartingBetween`, of these sport leagues only (#3955):
   * a league's notices job, for a league that hears about only its favorites. None for no sport
   * leagues. Don't use for: the sweep or a league with no favorites, which hear about every sport
   * league (`findDefaultListedSlotsStartingBetween`).
   * Due: the commissioner notices tell of a set once it starts within their two weeks.
   */
  findDefaultListedSlotsOfSportLeaguesStartingBetween(sportLeagueIds: readonly string[], after: Date, by: Date): Promise<CurrentSeasonSlotRow[]>;
  /**
   * The slot definitions these Season slots play, each once, in one read; an unknown id is left out,
   * and no ids read nothing. Called by: the commissioner notices about one set of slots, to find the
   * setups that list them. Don't use for: the slots themselves (`findCurrentSeasonSlots`).
   */
  findDefinitionIdsOfSlots(seasonSlotIds: readonly string[]): Promise<string[]>;
  /**
   * What each of these Season slots is called (#3498), by slot id, in one read; an unknown id is
   * left out, and no ids read nothing.
   * Called by: `AdminOverridePlaces`, which names the slot a standing override is on, and the root
   * admins' email about an automatic Re-settle (`SlotResettleNotices`), which names the slot;
   * `SportLeaguePageReader`, for the slot each rostered player's rating is as of.
   * Don't use for: a slot's dates (`findSlotStarts`) or its status (`SlotStatusRepository`).
   */
  findSlotNames(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotName>>;
  /**
   * When each of these Season slots locks, its kind and its sport league, by slot id, in one read;
   * an unknown id is left out, and no ids read nothing.
   * Called by: `SlotTiebreakerReader`, for the tiebreaker rule, which fixes a slot's game at its lock
   * and asks for a poll only for a week of a league whose feed sends one.
   * Don't use for: the lock alone (`findSlotLockTimes`), a slot's name (`findSlotNames`), or one
   * Game's or slot's lock with its event's (`EventLocksReader`).
   */
  findSlotLockKinds(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotLockKind>>;
  /**
   * When each of these Season slots locks, by slot id, null while it has no lock yet; an unknown id
   * is left out. One read, no joins, and no ids read nothing.
   * Returns: one time a slot.
   * Called by: `SlotTiebreakerReader`, for the tiebreaker games a root admin chooses among;
   * `SeasonSlotStartService`, for the lock an entered start left the slot with.
   * Don't use for: a slot's kind or league (`findSlotLockKinds`), or how its lock is worked out
   * (`EventLocksReader`).
   */
  findSlotLockTimes(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, Date | null>>;
  /**
   * These Season slots as the choice of the slots that hold a tier set reads them (#2044): where
   * each is in play, its definition, which templates list, and its status and lock, by slot id. An
   * unknown id is left out, and no ids read nothing. One read, remembered for the request.
   * Returns: the slot's own columns and its definition's place in play; no template.
   * Called by: `EventSetSlotReader`.
   * Don't use for: a slot's lock alone (`findSlotLockTimes`), its name (`findSlotNames`), or the
   * templates that list it (`SetTemplateReader.findListings`).
   */
  findSetChoiceSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SetChoiceSeasonSlot>>;
  /**
   * Each sport league's earliest start of each precision among its Season slots still to come at
   * `now` (#2977, #3537): a synced slot neither cancelled nor due, and those of `testSlotIds`,
   * which no sync schedules, so the caller says which are still to start. A league with no dated
   * slot to come has none. Three reads.
   * Called by: `SportLeagueOverviewReader`, which picks the one due first in the league's time zone.
   * Don't use for: one league's next slot, or a slot's start (`findSlotStarts`).
   * Due: the next start of each league's Season, for its overview.
   */
  findNextSlotStarts(now: Date, testSlotIds: readonly string[]): Promise<SportLeagueSlotStart[]>;
  /**
   * The Season slots of synced leagues whose posted span meets the window, or that are named here,
   * each with its league and its definition's name; never a test slot (#3065). One read.
   * Called by: `UpcomingStartsReader`, which leaves out one under way with nothing in the window.
   * Don't use for: a slot's lock or start alone (`findSlotLockTimes`, `findSlotStarts`).
   * Due: a root admin watches each posted start around now, before and as picks lock.
   */
  findSlotsToWatch(window: { from: Date; to: Date }, seasonSlotIds: readonly string[]): Promise<WatchedSeasonSlot[]>;
  /**
   * Each of these Seasons' names, by Season id, in one read; an unknown id is left out, and no ids
   * read nothing.
   * Called by: `AdminOverridePlaces`, which names the Season a standing override is in.
   * Don't use for: a Season's schedule state (`findScheduleStates`).
   */
  findSeasonNames(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * Takes the Season's row, in the caller's unit of work (#3005): the first step of a unit that
   * writes its slots or events, as an admin's entry of a slot's start or the schedule state does
   * (their facts' scope). With no unit of work open it throws.
   * Called by: `LeagueEventsSync`, for each of its writes.
   * Don't use for: the lock of a root admin's entry on a fact (`AdminOverrideEntries.lockFor`).
   */
  lockForWrite(sportLeagueSeasonId: string): Promise<void>;
  /**
   * Adds a labelled test slot of a definition to a Season (#2004), copying the definition's series
   * format and pairing, in the Season's phase for the definition's phase. Says why when it adds
   * none: the definition is not one of the league's, the Season lacks its phase, or the Season
   * already has a test slot of that label on that definition.
   */
  createTestSlot(input: TestSeasonSlotCreate): Promise<TestSlotCreateResult>;
  /**
   * Deletes a labelled test slot (#2075); a slot the sync keeps, or one that is gone, is left as it
   * is. An event on it must be deleted before it, in the same unit of work.
   * Called by: `SportLeagueService.deleteTestSlot`.
   * Don't use for: the event on the slot (`SportEventRepository.delete`).
   */
  deleteTestSlot(seasonSlotId: string): Promise<void>;
  /**
   * The sport catalog's facts of a Season's slots as its events sync reads them (#2005): each with
   * its definition and competition, the teams of its conference, its dates and window, and at this
   * provider mapping the tournament code it was linked to by name (#2011) and the games a root admin
   * confirmed on it (#2349). Test slots are left out, since the sync never reads or writes them. A
   * fixed number of reads however many slots.
   * Called by: `SyncSlotsReader`, which joins the event on each, its place at the provider and
   * whether a contest setup lists it.
   * Don't use for: test slots, which this leaves out (`findTestSyncSlotRows`); the slots a timed
   * start is asked for (`findTimedStartSlotRows`) or a poll is (`findWeekPollSlotRows`).
   */
  findSyncSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<SyncSlotRow[]>;
  /**
   * The Season's test slots for its events sync (#3290), only where the provider mapping's provider
   * names our own keys (`Provider.namesOurKeys`): none for any other provider, whose feed never
   * reaches a test slot. One read. Called by: `SyncSlotsReader`.
   * Don't use for: the Season's real slots (`findSyncSlotRows`), or the weeks a poll is asked for
   * (`findWeekPollSlotRows`).
   */
  findTestSyncSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<TestSyncSlotRow[]>;
  /**
   * The Season's scheduled slots with a start (#2781), test slots left out, each with its status,
   * its start and the tournament code the provider mapping was linked to it by (#2011): what a feed
   * is asked a timed start for. One read. Called by: `SyncSlotsReader.findTimedStartSlots`.
   * Don't use for: placing a feed's games in the slots (`findSyncSlotRows`), or their starts alone
   * (`findSlotStarts`).
   */
  findTimedStartSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<TimedStartSlotRow[]>;
  /**
   * The Season's slots of a kind that takes a weekly poll (`SlotKindDefinition.takesPoll`, #2165), each with its
   * status and start, the test slots last: a test slot only where the provider mapping's provider
   * names our own keys (#3290), as for `findTestSyncSlotRows`. One read.
   * Called by: `SyncSlotsReader.findWeekPollSlots`.
   * Don't use for: placing a feed's games in the slots (`findSyncSlotRows`, `findTestSyncSlotRows`),
   * or a slot's poll (`WeekPollReader`).
   */
  findWeekPollSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<WeekPollSlotRow[]>;
  /**
   * The session types a league's provider mapping plays as Rounds (#2045), with the provider league
   * it names; null for no such mapping. One read. Called by: `PlayedSessionsReader`, which adds
   * whether its provider names our own keys.
   * Don't use for: a league whose mapping is not known (`findScoresSessionTypes`).
   */
  findSessionTypes(sportLeagueProviderMappingId: string): Promise<MappingSessionTypes | null>;
  /**
   * The competition formats a league's provider mapping scores (#2430): PGA TOUR's BALLDONTLIE
   * mapping's individual stroke play. Empty for a mapping that states none. One read.
   */
  findScoredFormats(sportLeagueProviderMappingId: string): Promise<CompetitionFormat[]>;
  /**
   * The same, of the provider mapping the league's scores sync reads (#3288); null when its scores
   * are not synced. One read. Called by: `PlayedSessionsReader`.
   * Don't use for: a sync that already holds its provider mapping (`findSessionTypes`).
   */
  findScoresSessionTypes(sportLeagueId: string): Promise<MappingSessionTypes | null>;
  /**
   * The tournaments the events sync placed by name (#2011), in one transaction: an existing Season
   * slot linked to its tournament's code, or a new Season slot of the definition, in the Season's
   * competition for the definition's competition, with the definition's series format and pairing,
   * and linked. A definition whose competition the Season lacks gets no slot, and is answered in
   * `competitionMissing` so the sync can say so. A link already taken is skipped.
   */
  linkNameMatchedSlots(input: NameMatchedSlotsRecord): Promise<{ competitionMissing: string[] }>;
  /**
   * What the events sync or their Games learned of Season slots (#2005), in one unit of work: each
   * slot's dates, and the windows its feed confirmed. A slot's dates are written only where its
   * start is still the one the writer read (#3909): a root admin's start entered since stands, the
   * slot is answered as skipped, and the fill effects decided for it are not written, so the next
   * run decides it with the fill in view. Called by: `SeasonSlotDatesService`.
   * Don't use for: the event taking a slot (`SlotPlayWriter.takeSlots`), or a start a root admin enters (`writeSlotStart`).
   */
  recordSyncedSlots(input: SyncedSlotsRecord): Promise<SyncedSlotsWritten>;
  /**
   * The dates each of these Season slots holds, with its status, by the slot's id. One read however
   * many. Called by: `SeasonSlotDatesService`, which compares them with its Games' kickoffs.
   * Don't use for: the starts alone (`findSlotStarts`), or what its lock reads (`findSlotLockFacts`).
   */
  findSlotDates(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotDates>>;
  /**
   * What each of these Season slots' own locks is worked out from (#3077), by the slot's id: its
   * status, posted start, window and lock, with its league's time zone and the lock profile the
   * league names. One read however many. Called by: `EventLocksReader`, which adds the slot's Games,
   * from the event that plays it, and the profile's numbers.
   * Don't use for: a slot's dates alone (`findSlotStarts`), or where it stands (`SlotStatusRepository`).
   */
  findSlotLockFacts(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SlotLockFacts>>;
  /**
   * Writes the slots' new lock times (#3077), each only while the slot's lock has not passed at
   * `now`: a lock that has passed is never rewritten, whoever asks. With the follow-up jobs of the
   * move (`CONTEST_LOCKS_MOVED`, #3078). Called by: `LockTimeService`, in the unit of work that
   * writes the Games' locks with them.
   * Don't use for: a Game's lock (`SlotPlayWriter.writeGameLocks`).
   */
  writeSlotLocks(input: SlotLockWrites): Promise<void>;
  /**
   * What a root admin confirms a Season slot's games from (#2349), in a fixed number of reads: the
   * slot with its window, its league's selected provider mapping with the provider's id for its
   * Season, and the games confirmed on the Season's slots. Null for an unknown slot. Called by:
   * `SeasonSlotGamesService`, which asks how the mapping places the slot, the event on it and the
   * teams' names of their owners.
   * Don't use for: a slot's window alone (`findSlotWindowTarget`).
   */
  findSlotGameChoices(seasonSlotId: string): Promise<SeasonSlotGameChoices | null>;
  /**
   * A root admin's confirmation of the provider games a Season slot holds (#2349), in one
   * transaction: the slot keeps only these games, and a listed game confirmed on another slot of the
   * provider mapping moves here. The events sync places a game with no code only so, and never moves one.
   */
  setSlotGames(input: {
    sportLeagueId: string;
    sportLeagueProviderMappingId: string;
    seasonSlotId: string;
    externalIds: readonly string[];
  }): Promise<void>;
  /**
   * A Season slot as a root admin sets its date window (#2149), in one read: its status, the
   * mapping its league's events sync reads, and the windows already set on the other slots of its
   * Season competition. Null for an unknown slot. Called by: `SeasonSlotWindowService`, which asks
   * which of them that mapping places by window.
   * Don't use for: the window a slot's lock reads (`findSlotLockFacts`).
   */
  findSlotWindowTarget(seasonSlotId: string): Promise<SeasonSlotWindowTarget | null>;
  /**
   * A root admin's date window for a Season slot (#2149): its three columns written together, as the
   * database check holds them. Its locks follow in the writer's unit of work (#3111). The next
   * events sync places by it. `jobs`, what follows the slot's dates moving (#3884), are written with it.
   */
  setSlotWindow(seasonSlotId: string, window: SlotWindow, jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * What the Season slots themselves say to a root admin's start entry (#3498): each with its
   * league, Season, start and end, status and whether it is a test slot. Slots not found are left
   * out. One read however many. Called by: `SlotStartTargetsReader`, which adds the event on each
   * and whether a feed dates it; `SeasonSlotStartService`, for the Season it locks first and the
   * dates a removed fill clears; `WeekPollFillService`, for the week's league, Season and status;
   * `SportLeaguePageReader`, for when each event's slots start.
   * Don't use for: the start alone (`findSlotStarts`).
   */
  findSlotStartFacts(seasonSlotIds: readonly string[]): Promise<SeasonSlotStartFacts[]>;
  /**
   * The league's latest COMPLETED Season slot that is not test data, by its start; null before any.
   * One read. Called by: `RatingFactsReader`, for the slot a run's ratings are as of.
   * Don't use for: the slots a rating window reads (`findRatingWindowSlots`).
   */
  findLatestCompletedSlotId(sportLeagueId: string): Promise<string | null>;
  /**
   * The COMPLETED slots, not test data, of a Season and the one before it, each with its start, null
   * for one with none, in no particular order: what a rating window reaches (`ratingWindowSeasonIds`). None for a Season that is not the
   * league's. Two reads. Called by: `RatingFactsReader`, which asks the events owner for their Games.
   * Don't use for: slots a window still waits for (`findOpenWeekSlots`).
   */
  findRatingWindowSlots(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWindowSlot[]>;
  /**
   * The slots of these definitions, not test data and still SCHEDULED or IN_PROGRESS, of a Season
   * and the one before it, each with its rule week (`calendarWeek`) once its competition's first
   * game is read; one with no week yet is left out. Two reads; none for no definitions.
   * Called by: `RatingFactsReader`, for the definitions the events feed places by calendar week.
   * Don't use for: slots already COMPLETED (`findRatingWindowSlots`).
   */
  findOpenWeekSlots(sportLeagueId: string, sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]): Promise<OpenWeekSlot[]>;
  /**
   * The team each of a Season's team rows is, by the row's id. One read.
   * Called by: `RatingFactsReader`, for the team each rostered player is on; `SportLeaguePageReader`,
   * for the same on the League page; `ProviderRemapRows`, for the teams it re-maps.
   * Don't use for: a team's name, which is the participants owner's.
   */
  findTeamsOfSeason(sportLeagueSeasonId: string): Promise<ReadonlyMap<string, string>>;
  /**
   * Each of these Season slots' start with its precision, null for one with none, by slot id, in one
   * read; an unknown id is left out, and no ids read nothing (#3994). Called by: the events sync and
   * the overrides, which compare a standing start fill with what is stored. Don't use for: whether
   * the start may be entered (`SlotStartTargetsReader`).
   */
  findSlotStarts(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, StartWithPrecision | null>>;
  /**
   * Writes one Season slot's start and end as a root admin's fill or its removal (#3498): a null
   * start clears it. Its locks follow in the writer's unit of work (#3111). One statement.
   */
  writeSlotStart(write: SeasonSlotStartWrite): Promise<void>;
}

/** What a Season slot says to a root admin's start entry (#3498): `findSlotStartFacts`. */
export interface SeasonSlotStartFacts {
  seasonSlotId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  isTestData: boolean;
  status: SeasonSlotStatus;
  /** Its start with its precision; null with none. */
  start: StartWithPrecision | null;
  /** Its end with its precision; null with none. */
  end: StartWithPrecision | null;
}

/** The session types a provider mapping plays as Rounds (`findSessionTypes`). */
export interface MappingSessionTypes {
  /** The provider league the mapping names, whose provider says whether its documents name our own keys. */
  providerLeagueId: string;
  sessionTypes: string[];
}

/** A completed Season slot a rating window reaches (`SportLeagueSeasonRepository.findRatingWindowSlots`). */
export interface RatingWindowSlot {
  seasonSlotId: string;
  startsAt: Date | null;
}

/** A Season slot not over yet, with the week it plays (`SportLeagueSeasonRepository.findOpenWeekSlots`). */
export interface OpenWeekSlot {
  seasonSlotId: string;
  sportLeagueSeasonId: string;
  /** Its week by the one global calendar-week rule, from its competition's first game. */
  week: CalendarWeek;
}

/** One Season slot's start and end as a root admin's fill writes them (#3498); a null start clears it. */
export interface SeasonSlotStartWrite {
  seasonSlotId: string;
  start: StartWithPrecision | null;
  end: StartWithPrecision | null;
  /** What follows the slot's dates moving (#3884), written with them. */
  jobs: readonly BackgroundJobRequest[];
}

/** A league's slot definition, as a list a root admin picks one from names it. */
export interface SlotDefinitionName {
  slotDefinitionId: string;
  key: string;
  slotKind: SlotKind;
  weekNumber: number | null;
  name: string | null;
}

/**
 * A league's slot definitions as "link to existing" on a SLOT_NAME_UNMATCHED finding asks about them
 * (#2011). The names a Provider's tournaments are matched by are the provider data owner's
 * (`ProviderDefinitionMappingRepository.findSlotNamePatterns`).
 */
export interface SlotDefinitionReader {
  /**
   * The league's provider mapping its events sync reads (#3288), when that mapping is to the
   * Provider; else null: a league may map several leagues of one Provider, and a name pattern on
   * another mapping would never be read. One read. Called by: `ProviderSyncFindingService`.
   * Don't use for: the mappings its other syncs read (`SportLeagueSyncReader.findSyncProvidersOf`).
   */
  findEventsMappingAt(sportLeagueId: string, providerId: string): Promise<string | null>;
  /**
   * These slot definitions' names, in key order. One read; none for no ids. Called by:
   * `ProviderSyncFindingService`, for the definitions a mapping's name patterns are on.
   * Don't use for: a Season's slots (`SportLeagueSeasonRepository`).
   */
  findNames(slotDefinitionIds: readonly string[]): Promise<SlotDefinitionName[]>;
  /**
   * The sport league's slot definitions with these ids, in play order, as a contest setup lists them
   * (#2010); another league's are left out, so a setup can list only its own league's. One read; none
   * for no ids.
   * Called by: `ContestConfigTemplateService`, for the slots a root admin's edit asks for.
   * Don't use for: the slots a setup lists already, which are read with it, or what definitions are
   * called (`findNames`).
   */
  findOfSportLeague(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ContestTemplateSlot[]>;
}

/** One definition a tournament can be linked to, with the names that already place tournaments on it. */
export interface SlotNamePatternChoice extends SlotDefinitionName {
  patterns: string[];
}

/** The Season slots tournaments were placed on by name, for `linkNameMatchedSlots`. */
export interface NameMatchedSlotsRecord {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  sportLeagueProviderMappingId: string;
  links: ReadonlyArray<{ seasonSlotId: string; code: string }>;
  creates: ReadonlyArray<{ slotDefinitionId: string; code: string }>;
}

/** A Season slot as a root admin sets its date window (#2149): `findSlotWindowTarget`. */
export interface SeasonSlotWindowTarget {
  seasonSlotId: string;
  slotDefinitionId: string;
  status: SeasonSlotStatus;
  /** The mapping the league's events sync reads, which says how a slot is placed; null with no events sync. */
  eventsMappingId: string | null;
  /**
   * The windows set on the other slots of the same Season competition: the sync places a game in
   * the first window holding it, so those the mapping places by window must not overlap.
   */
  otherWindows: Array<{ seasonSlotId: string; slotDefinitionId: string; key: string; startsAt: Date; endsAt: Date }>;
}

/** A Season slot as a root admin confirms its games (#2349): `findSlotGameChoices`. */
export interface SeasonSlotGameChoices {
  seasonSlotId: string;
  slotDefinitionId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The league's selected provider mapping and its id for the Season; null without a mapping. */
  provider: { sportLeagueProviderMappingId: string; providerSeasonId: string | null } | null;
  /** The slot's window, which proposes games; null while it has none. */
  window: { startsAt: Date; endsAt: Date } | null;
  /** Each game confirmed on a slot of the Season under the mapping, by the provider's game id: that slot. */
  confirmed: ReadonlyMap<string, string>;
}

/** The dates a Season slot holds, and its status (`findSlotDates`). */
export interface SeasonSlotDates {
  startsAt: Date | null;
  /** How precise `startsAt` is (#3097); null exactly when it is. */
  startsAtPrecision: StartPrecision | null;
  endsAt: Date | null;
  /** How precise `endsAt` is (#3570); null exactly when it is. */
  endsAtPrecision: StartPrecision | null;
  status: SeasonSlotStatus;
}

/** What a sport league's locks are worked out by: its time zone, and the lock profile it names. */
export type SportLeagueLockSettings = Pick<SportLeague, 'timeZone' | 'platformLockProfileId'>;

/** What a Season slot's own lock reads (`findSlotLockFacts`), beside its Games'. */
export interface SlotLockFacts {
  seasonSlotId: string;
  status: SeasonSlotStatus;
  startsAt: Date | null;
  /** How precise `startsAt` is (#3097); null exactly when it is. A day-only start locks by the profile's fallback. */
  startsAtPrecision: StartPrecision | null;
  windowStartsAt: Date | null;
  lock: LockTime | null;
  /** What its sport league's locks are worked out by. */
  sportLeague: SportLeagueLockSettings;
}

/** New slot locks to write (`writeSlotLocks`), each only while the slot's lock has not passed at `now`. */
export interface SlotLockWrites {
  slots: ReadonlyArray<{ seasonSlotId: string } & LockTime>;
  now: Date;
  /** Written with them: what follows the event's locks moving, its Games' too. */
  jobs: readonly BackgroundJobRequest[];
}

/** Season slots' dates from the feed or their Games, and the windows it confirmed, for `recordSyncedSlots`. */
export interface SyncedSlotsRecord {
  /** Each slot's new dates, with the start the writer read them against (`read`): the write is a compare and set on it (#3909). */
  slotDates: ReadonlyArray<{ seasonSlotId: string; startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; endsAtPrecision: StartPrecision; read: SlotStartRead }>;
  /** Season slots whose TENTATIVE window the feed has now placed a game in: they become CONFIRMED (#2012). */
  confirmedWindows: readonly string[];
  /**
   * What the slots' new starts did to the root admins' standing start fills (#3498), written in the
   * same transaction: a fill a timed start replaced or agreed with closes. None where no fill stood.
   */
  startFills: { at: Date; effects: readonly SlotStartFillEffect[] };
  /** What follows the slots' dates moving (#3884), written in the same transaction. */
  jobs: readonly BackgroundJobRequest[];
}

/** A Season slot's start as a writer read it, unset where it had none: what a slot-date write compares against (#3909). */
export interface SlotStartRead {
  startsAt: Date | null;
  startsAtPrecision: StartPrecision | null;
}

/** What a slot's new start does to the fill standing on it (#3498), named by its slot so a skipped slot's effect is left out (#3909). */
export type SlotStartFillEffect = AdminOverrideSyncEffect & { seasonSlotId: string };

/** What `recordSyncedSlots` wrote: the slots whose start moved under the writer, whose dates and fill effects it left alone (#3909). */
export interface SyncedSlotsWritten {
  skippedSeasonSlotIds: string[];
}

/** What adding a test slot did: the slot, or why there is none. */
export type TestSlotCreateResult =
  | { outcome: 'CREATED'; slot: SportLeagueSeasonSlot }
  | { outcome: 'DEFINITION_NOT_FOUND' }
  | { outcome: 'COMPETITION_NOT_IN_SEASON' }
  | { outcome: 'LABEL_TAKEN' };

/** One Season of a league as its next Season's checks and proposal read it (#1995). */
export interface NextSeasonFactsSeason {
  id: string;
  name: string;
  championshipYear: number;
  startsAt: Date;
  endsAt: Date;
  /** Its id at the mapping the league's events sync reads; null when it has none there. */
  providerSeasonId: string | null;
}

export interface NextSeasonFacts {
  sportLeagueId: string;
  sportLeagueName: string;
  /** The mapping its events sync reads (#3288), and the provider league it names. Null for a league with no feed, which takes no Season. */
  eventsMapping: { id: string; providerLeagueId: string } | null;
  /** Latest first, by start. */
  seasons: NextSeasonFactsSeason[];
}

export interface NextSeasonCreate {
  /** The new Season's id, chosen before the write so its follow-up jobs can name it. */
  id: string;
  sportLeagueId: string;
  sportLeagueProviderMappingId: string;
  name: string;
  championshipYear: number;
  startsAt: Date;
  endsAt: Date;
  providerSeasonId: string;
  /** The league's current Season after the write, when it moves; undefined leaves it. */
  currentSeasonId?: string;
  /** When it was added: the league's NEXT_SEASON_MISSING finding resolves at it, in the same write (#3303). */
  createdAt: Date;
}

/** CONFLICT: a Season written meanwhile took its championship year or provider id. */
export type NextSeasonCreateOutcome = 'CREATED' | 'CONFLICT';

export interface SeasonProviderIdLookup {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  providerLeagueId: string;
  providerSeasonId: string;
}

export interface SeasonProviderIdFacts {
  sportLeagueName: string;
  /** Null for a Season not of the league. */
  seasonName: string | null;
  /** The league's mapping to the provider league; null when it is not mapped to it. */
  sportLeagueProviderMappingId: string | null;
  /** The Season's id at that mapping already; null when it has none. */
  providerSeasonIdThere: string | null;
  /** The name of the Season of the league that has `providerSeasonId` at that mapping; null for none. */
  holderName: string | null;
}

export interface SeasonProviderIdAdd {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  sportLeagueProviderMappingId: string;
  providerSeasonId: string;
}

/** CONFLICT: an id written meanwhile for the Season there, or another Season's with the same value. */
export type SeasonProviderIdAddOutcome = { outcome: 'ADDED'; sportLeagueSeasonProviderMappingId: string } | { outcome: 'CONFLICT' };

/** What the sport catalog holds of a Season test slot its events sync reaches by its own id (#3290). */
export interface TestSyncSlotRow extends Pick<SyncSeasonSlot,
  | 'seasonSlotId' | 'slotDefinitionId' | 'key' | 'slotKind' | 'slotName' | 'matchFormat' | 'status'
  | 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision'
  | 'seasonCompetitionId' | 'competitionName' | 'competitionGrouping'> {
  sportLeagueId: string;
}

/** What the sport catalog holds of a Season slot its events sync places games in. */
export interface SyncSlotRow extends TestSyncSlotRow, Pick<SyncSeasonSlot, 'linkedCode' | 'confirmedGameIds'> {
  /** The dates a root admin set on it as its window (#2012); null for none. */
  window: SlotWindow | null;
  /** Its week by the calendar-week rule (`calendarWeek`), for a definition the provider places by week; null for a definition with no week number, and until its competition's first game is read. */
  calendarWeek: CalendarWeek | null;
  /** The teams that hold its competition's conference this Season (#2052); null for a competition with no conference. */
  conferenceTeamIds: string[] | null;
}

/** A scheduled Season slot a feed may be asked a timed start for (`SportLeagueSeasonRepository.findTimedStartSlotRows`). */
export interface TimedStartSlotRow extends Pick<SyncSeasonSlot, 'status' | 'startsAt' | 'startsAtPrecision' | 'linkedCode'> {
  slotDefinitionId: string;
}

/** A Season slot whose kind takes a weekly poll (`SportLeagueSeasonRepository.findWeekPollSlotRows`). */
export interface WeekPollSlotRow extends Pick<SyncSeasonSlot, 'seasonSlotId' | 'status' | 'startsAt' | 'testSlot'> {
  slotDefinitionId: string;
  /** What the slot's kind is, attached by the adapter (#4515). */
  kindDefinition: SlotKindDefinition;
}

/** What deleting a test slot checks of it first. */
export interface TestSlotFacts {
  sportLeagueId: string;
  isTestData: boolean;
}

/** A Season slot with the sport league and Season it is in. */
export interface SeasonSlotInSeason {
  slot: SportLeagueSeasonSlot;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
}

/** What a Season slot is called (`SportLeagueSeasonRepository.findSlotNames`). */
export interface SeasonSlotName {
  /** A test slot's label, or the league's proper name for it; null: screens use the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
}

/** A Season slot as the choice of the slots that hold a tier set reads it (`SportLeagueSeasonRepository.findSetChoiceSlots`). */
export interface SetChoiceSeasonSlot {
  /** Where it is in play (`compareInPlayOrder`). */
  place: PlayOrderSlot;
  slotDefinitionId: string;
  status: SeasonSlotStatus;
  /** Its lock (#3078); null while none is set. */
  locksAt: Date | null;
}

/** When a Season slot locks, its kind and its league (`SportLeagueSeasonRepository.findSlotLockKinds`). */
export interface SeasonSlotLockKind {
  /** The Season slot's lock (#3078); null while none is set. */
  lockTime: Date | null;
  /** What the slot's kind is, attached by the adapter (#4515). */
  kindDefinition: SlotKindDefinition;
  sportLeagueId: string;
}

/** A labelled test slot to add to a Season (#2004). */
export interface TestSeasonSlotCreate {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  slotDefinitionId: string;
  label: string;
  /** Its start as stated, stored with its precision (#3707). */
  start: StartWithPrecision;
  /** Its end as stated, or null when it is not known. */
  end: StartWithPrecision | null;
}

/** What the sport catalog holds of a sport league's Clutch Card offer (#2030): its profiles, and the provider league each sync it reads names. */
export interface ClutchCardLeagueRow extends ClutchCardProfiles {
  id: string;
  name: string;
  syncs: Array<{ syncKind: ProviderSyncKind; providerLeagueId: string }>;
}

/**
 * The sport leagues as their Clutch Card offer asks about them (#2030). Whether a league offers it
 * also rests on the provider data and is asked of `ClutchCardOfferingReader` (sport catalog
 * module), the one caller of these.
 */
export interface ClutchCardLeagueRepository {
  /**
   * These leagues' profiles and the provider leagues their roster and box scores syncs read, in one
   * read however many. Don't use for: whether a league offers the card (`ClutchCardOfferingReader`).
   */
  findLeagues(sportLeagueIds: readonly string[]): Promise<ClutchCardLeagueRow[]>;
  /** The leagues whose box scores sync reads one of the provider's leagues, by id (#3536). One read. Don't use for: the leagues another sync reads it for. */
  findIdsReadingStatsFrom(providerId: string): Promise<string[]>;
  /**
   * Holds the league's row `FOR SHARE` in the caller's unit of work while a player-pick contest is
   * created on it (#3520). Don't use for: an edit of the league (`holdForProfileEdit`).
   */
  holdForContestCreate(sportLeagueId: string): Promise<void>;
  /**
   * Holds the leagues' rows `FOR NO KEY UPDATE`, in id order, in the caller's unit of work while a
   * change may take their Clutch Card away (#3520, #3536). Don't use for: a contest being created
   * (`holdForContestCreate`).
   */
  holdForProfileEdit(sportLeagueIds: readonly string[]): Promise<void>;
}
