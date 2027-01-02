/**
 * Builds the event-core services from their Prisma adapters (#236). Route modules and the
 * contest-side modules that read an event's tiers (selections, contests, contest management)
 * take their services from here, so each service is assembled in one place.
 */

import { ScoringFamily, type ProviderCode } from '@poolmaster/shared/domain';

import type { EventBracketSeatsReads } from './event-bracket-seats-reader';
import type { EventSetSlotReads } from './event-set-slot-reader';
import type { SeasonSlotSeatsReads } from './season-slot-seats-reader';
import { systemClock, type Clock } from '../../core/clock';
import { SlotTiebreakerReader } from './slot-tiebreaker-reader';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import { AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';
import { RootAdminKickoffEntry } from './root-admin-kickoff-entry';
import { WeekPollFillService } from './week-poll-fill-service';
import { SeasonSlotDatesService } from './season-slot-dates-service';
import { SeasonSlotStartService } from './season-slot-start-service';
import { GameStatusEntry } from './game-status-entry';
import { RoundCallOffEntry } from './round-call-off-entry';
import type { RoundCallOffOwners } from '../scoring-families/round-call-off';
import { GameSideLineEntry } from './game-side-line-entry';
import { GolfRoundEntry } from './golf-round-entry';
import { RaceResultEntry } from './race-result-entry';
import { BoxScoreStatEntry } from './box-score-stat-entry';
import { FieldRowPlaceEntry } from './field-row-place-entry';
import { AdminEntryConsequences, type AdminEntryConsequencesDeps } from '../admin-overrides/admin-entry-consequence';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { ProviderRemapRows } from '../ingestion/remap/provider-remap-rows';
import { GamePlayerStatWriter, type GamePlayerStatWriterOptions } from '../ingestion/stats/game-player-stat-writer';
import { FinalBoxScoreWait, type FinalBoxScoreWaitDeps } from '../ingestion/stats/final-box-score-wait';
import { RescheduleNoticeGap } from './reschedule-notice-gap';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { FastifyBaseLogger } from 'fastify';
import { StrokePlayResultService } from '../scoring-families/stroke-play/stroke-play-result-service';
import { type EventDerivations } from './event-derivations';
import type { GameScoreWriterDeps } from '../scoring-families/head-to-head/game-score-writer';
import { RaceResultService } from '../scoring-families/finish-position/race-result-service';
import { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import type { AdminOverridePlaces } from '../admin-overrides/admin-override-places';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import { SportLeagueService, type SportDataProviderLookup } from '../sport-catalog/sport-league-service';
import { NO_PROVIDERS } from '../ingestion/provider-lookup';
import { EventLifecycleService, type EventLifecycleContestDeps, type EventSettlementDeps, type FinishedSportEventSettlement } from './event-lifecycle-service';
import type { DomainEvents } from '../domain-events';
import { EventFactEntries } from './event-fact-entries';
import type { LockTimeService } from './lock-time-service';
import { SportEventService } from './service';
import { SportEventBracketService, type SportEventBracketServiceDeps } from './sport-event-bracket-service';
import { ProviderGameSlateService } from './provider-game-slate';
import { SportEventParticipantService, type SportEventParticipantServiceDeps } from './sport-event-participant-service';
import { EventFieldReader } from './event-field-reader';
import { EventReleaseFactsReader } from './event-release-facts-reader';
import { EventGamesReader } from './event-games-reader';
import { EventResultsReader } from './event-results-reader';
import { GameResultsReader } from './game-results-reader';
import { SportEventRoundService } from './sport-event-round-service';
import { SportEventContestService } from './sport-event-contest-service';
import { SettledSlotCorrections } from '../scoring-families/settled-slot-corrections';
import { BracketSeatService } from './bracket-seat-service';
import type { SportEventTierService } from './sport-event-tier-service';
import { PlayerTierSetService, type PlayerTierSetServiceDeps } from './player-tier-set-service';
import type { SlotStartTargetsReads } from './slot-start-targets-reader';
import type { PlayedSessionsReads } from '../sport-catalog/played-sessions-reader';
import type { FieldRatingsReads } from './field-ratings-reader';
import type { SyncSlotsReads } from './sync-slots-reader';
import type { EventLocksReads } from './event-locks-reader';
import type { LockRuleReader } from '../sport-catalog/lock-rule-reader';
import type {
  BackgroundJobRepository,
  BracketSeatRepository,
  ContestSetupRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestRepository,
  CupRepository,
  EmailMessageRepository,
  EventPageRepository,
  EventSeasonReader,
  FieldGameRepository,
  GamePlayerStatRepository,
  ScoringFamilyDefinitionReader,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
  PricingProfileDefinitionReader,
  PlatformRatingProfileRepository,
  PlatformLockProfileRepository,
  PlatformScoringProfileRepository,
  PlatformTierProfileRepository,
  PlayerPickContestReader,
  PlayerTierSetRepository,
  WeekPollReader,
  WeekPollWriter,
  ProviderDefinitionMappingRepository,
  ProviderSettingsRepository,
  ProviderSyncFindingRepository,
  SeatPickVoidWriter,
  SlotPlayReader,
  SlotPlayWriter,
  SlotStatusRepository,
  SlotTiebreakerRepository,
  SlotResultsBatchRepository,
  LeagueRepository,
  SportEventContestReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  SportRepository,
  AdminOverrideRepository,
  UnitOfWork,
  SlotKindDefinitionReader,
} from '@poolmaster/shared/db';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface EventPorts {
  /** What each scoring family is (#4420). */
  readonly scoringFamilyDefinitions: ScoringFamilyDefinitionReader;
  readonly adminOverrides: Pick<AdminOverrideRepository,
    | 'closeByAdmin' | 'closeManyByAdmin' | 'lockScope' | 'deleteOfSportLeague' | 'open' | 'openMany' | 'overridesOnGames' | 'standingOverride' | 'standingOverridesForFieldRows'
    | 'standingOverridesOf' | 'standingOverridesOfResults' | 'standingOverridesOfLeague' | 'standingOverridesOn' | 'standingOverridesOnValuationsOf' | 'standingOverridesToWrite'>;
  /** What a list of standing overrides names each one's place by (#3975), joined from the owners of those rows. */
  readonly adminOverridePlaces: AdminOverridePlaces;
  readonly backgroundJobs: Pick<BackgroundJobRepository, 'hasActiveJob'>;
  readonly bracketSeats: Pick<BracketSeatRepository, 'findPublishedSeatsOfCompetitions' | 'findSlotSeats' | 'isEventSeatsFed' | 'linkTestPlayInSlots' | 'setPlayInLinks' | 'setSeasonSeedGroupNames' | 'setTeams'>;
  readonly eventBracketSeats: EventBracketSeatsReads;
  readonly eventSetSlots: EventSetSlotReads;
  readonly slotKindDefinitions: SlotKindDefinitionReader;
  /** What an event asks of its Season and sport league (#3993). */
  readonly eventSeasons: Pick<EventSeasonReader, 'findPlacedGames' | 'findSeating' | 'scoresFormat'>;
  readonly seasonSlotSeats: SeasonSlotSeatsReads;
  /** The Season's slots the events sync places games in. */
  readonly syncSlots: SyncSlotsReads;
  readonly slotStartTargets: Pick<SlotStartTargetsReads, 'findTarget'>;
  readonly playedSessions: PlayedSessionsReads;
  /** The event pages and the leagues' cups on a sport league, counted before it is deleted (#1400). */
  readonly eventPages: Pick<EventPageRepository, 'countOfSportLeague'>;
  readonly cups: Pick<CupRepository, 'countOfSportLeague'>;
  readonly lockRules: Pick<LockRuleReader, 'findRule'>;
  readonly eventLocks: Pick<EventLocksReads, 'findSlotLocks'>;
  readonly sportLeagueSyncs: SportLeagueSyncReads;
  /** The event on a Season slot. */
  readonly slotPlays: Pick<SlotPlayReader, 'findEventIdOnSlot' | 'findEventOnSlot' | 'findSlotKickoffs' | 'findSlotIdsOfEvents'>;
  readonly slotPlayWriter: Pick<SlotPlayWriter, 'setPlayInAdvances' | 'takeSlots'>;
  readonly seatPickVoids: SeatPickVoidWriter;
  /** Whether an event's, a slot's or a Season's championship year takes no change any more (#4017). */
  readonly championshipYears: ChampionshipYearFrozenRead;
  /** A league's unfinished player-pick contests, which a profile edit may not strand (#3520). */
  readonly clutchCardOfferings: ClutchCardOfferingReader;
  readonly contestSetups: Pick<ContestSetupRepository, 'countSetups' | 'countSetupsOfSportLeague' | 'findContestTypesOfSetups' | 'findSlotDefinitionIdsOfTieredSetups' | 'hasSetupPickingPlayers'>;
  readonly contestEntryRoundMatchPredictions: Pick<ContestEntryRoundMatchPredictionRepository, 'hasAnyOnMatch'>;
  readonly contests: Pick<ContestRepository, 'countCancellationReach' | 'countOnEvent' | 'findBySportEvent' | 'findRankedWeeksPastRemoval' | 'findSquaresOnGames' | 'findUnfinishedRankedContests' | 'lockRankedContestsOfWeek' | 'moveStatus' | 'recheckRemindersOnEvent'>;
  /** The contests on an event that have a board, whose boards show a field row's status move (#3300). */
  readonly emailMessages: Pick<EmailMessageRepository, 'findEventsToldOfMoveSince' | 'findLastToldStarts'>;
  readonly fieldGames: Pick<FieldGameRepository, 'applyResults' | 'findResults' | 'findRoundGame' | 'findRoundGameById' | 'findRoundGamesByIds' | 'findRoundResults' | 'findSideResults' | 'findStandings' | 'findStandingsOfRows' | 'hasFeedFinal' | 'hasUndecidedRounds'>;
  /** What a customer league is called, on the root admin's list of an event's contests (#3995). */
  readonly leagues: Pick<LeagueRepository, 'findNames'>;
  readonly gamePlayerStats: Pick<GamePlayerStatRepository, 'emptyStatValue' | 'findFinalBoxScoreAwaitedGames' | 'findGameStats' | 'findLatestFinalBoxScoreAt' | 'findPlayerLine' | 'findStatGames' | 'findStats' | 'replaceGameStats'>;
  readonly playerPickContests: Pick<PlayerPickContestReader, 'findSettledSlotIds'>;
  readonly participantProviderMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent' | 'findOfKindInLeague'>;
  readonly participants: Pick<SportLeagueParticipantRepository, 'countBySportLeagues' | 'findByIds' | 'findBySportLeague' | 'findIdsInLeague' | 'updateRankings'>;
  readonly pricingProfileDefinitions: Pick<PricingProfileDefinitionReader, 'definitionOf'>;
  readonly platformRatingProfiles: Pick<PlatformRatingProfileRepository, 'exists'>;
  readonly platformLockProfiles: Pick<PlatformLockProfileRepository, 'findById'>;
  readonly platformScoringProfiles: Pick<PlatformScoringProfileRepository, 'exists'>;
  readonly platformTierProfiles: Pick<PlatformTierProfileRepository, 'findById' | 'findBySportLeague'>;
  readonly fieldRatings: FieldRatingsReads;
  readonly playerTierSets: Pick<PlayerTierSetRepository, 'findActivePlayerRows' | 'writeSet'>;
  /** How many teams a league's weekly poll ranks (#3975), joined from the sport catalog's and the providers' answers. */
  readonly leaguePollSizes: LeaguePollSizes;
  /** The events owner's stored week polls and their one writer (#3975). */
  readonly weekPolls: Pick<WeekPollReader, 'findWeekPolls'>;
  readonly weekPollWriter: WeekPollWriter;
  /** The providers' owner's answer of how many teams a provider league's poll ranks, for the provider switch gate. */
  readonly providerSettings: Pick<ProviderSettingsRepository, 'findPollRankCounts' | 'findBoxScoreWaits'>;
  /** What a league's mapping to a provider league names: a position, for the syncs offered there, and tournaments, for the events sync. */
  readonly providerDefinitionMappings: Pick<ProviderDefinitionMappingRepository, 'namesPosition' | 'findSlotNamePatterns'>;
  readonly providerRemap: ProviderRemapRows;
  readonly providerSyncFindings: Pick<ProviderSyncFindingRepository, 'countOpen' | 'resolveOpenBelowError'>;
  readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots' | 'findStatus'>;
  readonly slotTiebreakers: Pick<SlotTiebreakerRepository, 'findChoice' | 'findChoicesByEvent' | 'findTiebreakerGameIds'>;
  readonly sportEventContests: Pick<SportEventContestReader, 'countAllOnEvent' | 'countPicksOfRow' | 'findContests' | 'findPickedRowIds'>;
  readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'createMany' | 'delete' | 'deleteMany' | 'findBracketTeams' | 'findById' | 'findBySportEvent' | 'findCompetitorNames' | 'findFieldForEvent' | 'findFieldRow' | 'findFieldRowStatus' | 'findFieldTeams' | 'findOnField' | 'findSlotField' | 'findTeamRows' | 'hasField' | 'isSeated' | 'updateMany'>;
  readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'applySync' | 'findBySportEvent' | 'findProviderIdsBySportEvent' | 'findProviderIdsHeldElsewhere' | 'findSideResultId'>;
  readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'addMatches' | 'applyResults' | 'countBySportEvents' | 'countWeekGamesBySportEvents' | 'edit' | 'findGameInEvent' | 'findGameLocks' | 'findGameTimes' | 'findMatchResults' | 'findMatchLinks' | 'findMovedToSlots' | 'findNextSquaresLocks' | 'findPostponedOrMoved' | 'findResultsByGameIds' | 'findResultsBySportEvent' | 'findResultsInRound' | 'findResultsInSeasonSlot' | 'findRoundCompletedAt' | 'findScheduledGames' | 'findSchedulesByMatchIds' | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSeatedFieldRowIds' | 'findShapeAtPlace' | 'findShapesBySportEvents' | 'findShapesInSeasonSlots' | 'findSlotsStillToLock' | 'findSlotsWithMatchupsKnown' | 'findSquaresGameSlot' | 'findSquaresGames' | 'findParticipantsInSeasonSlots' | 'placeSides' | 'replaceBracket' | 'roundHoldsPeriodScore' | 'saveGamePeriodScores'>;
  /** Held only to build the game results reader (#4052). */
  readonly slotResultsBatch: SlotResultsBatchRepository;
  readonly sportEventRounds: Pick<SportEventRoundRepository, 'countCalledOffRounds' | 'createMany' | 'findByNumber' | 'findBySportEvent' | 'findIdByNumber' | 'findResultFacts' | 'reschedule'>;
  readonly sportEventSlotParticipantValuations: Pick<SportEventSlotParticipantValuationRepository, 'findIdsOfRows' | 'findLastPlaces' | 'findOfRows'>;
  readonly sportEventSlotTiers: Pick<SportEventSlotTierRepository, 'findByKeys'>;
  readonly sportEvents: Pick<SportEventRepository, 'countBySportLeagues' | 'countParticipants' | 'countTiers' | 'countUnpricedActiveParticipants' | 'countUntieredActiveParticipants' | 'createMany' | 'delete' | 'deleteProviderRefs' | 'edit' | 'existsById' | 'findAutoReleaseCheck' | 'findBracketSyncTarget' | 'findCoveredAtProvider' | 'findEmptyTierNumbers' | 'findFeedScope' | 'findFieldFeedIds' | 'findHandEntryState' | 'findIdsAtProviderId' | 'findIdsByProviderRefs' | 'findIdsPlayingIn' | 'findNameShape' | 'findPlay' | 'findPlayerSetDue' | 'findRowById' | 'findScoringFamily' | 'findSlots' | 'findSlotsInPlayOrder' | 'findSport' | 'findSyncDetail' | 'findSyncDetails' | 'findSyncedByIds' | 'findSyncedByProviderRefs' | 'findWithMatchFormats' | 'findWithRoundCounts' | 'lockForWrite' | 'markFieldChanged' | 'markScheduleChanged' | 'moveStatus' | 'recordAutoReleaseCheck' | 'writeFacts'>;
  readonly sportLeagueSeasons: Pick<SportLeagueSeasonRepository, 'createTestSlot' | 'deleteTestSlot' | 'findScoredFormats' | 'findSlotDates' | 'findSlotLockKinds' | 'findSlotLockTimes' | 'findSlotStartFacts' | 'findSlotStarts' | 'findTestSlotFacts' | 'linkNameMatchedSlots' | 'recordSyncedSlots' | 'writeSlotStart'>;
  readonly sportLeagues: Pick<SportLeagueRepository, 'delete' | 'edit' | 'ensureMapping' | 'existsById' | 'findAll' | 'findCurrentSeason' | 'findEventDefaults' | 'findMappingsSyncing' | 'findNames' | 'findPlayerTierProfileId' | 'findReleaseSettings' | 'findSettings' | 'lockForDelete' | 'setActive' | 'setSyncProviders'>;
  readonly sports: SportRepository;
}

/**
 * What a field's result writer is handed whatever its family: the one read of the root admins'
 * overrides a feed's result write makes, under its scope's lock, and what the event's scoring
 * family is (#4420).
 */
interface FieldResultPorts {
  readonly scoringFamilyDefinitions: ScoringFamilyDefinitionReader;
  readonly adminOverrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
}

export function createPlayerTierSetService(
  ports: Pick<EventPorts, 'gamePlayerStats' | 'participants' | 'platformTierProfiles' | 'providerSettings' | 'fieldRatings' | 'playerTierSets' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'sportLeagues'>,
  options: {
    /** The box score reads a build waiting on its rated slot's final box scores asks for (#2688). */
    jobs: FinalBoxScoreWaitDeps['jobs'];
    /** Where a final box score overdue is raised (#2688). */
    findings: FinalBoxScoreWaitDeps['findings'];
    /** How soon it looks again while it waits. */
    boxScoreWait: FinalBoxScoreWaitDeps['tuning'];
    /** What follows a set being built (#3921): an event page's offer opens on it. */
    domainEvents: PlayerTierSetServiceDeps['domainEvents'];
  },
  logger?: FastifyBaseLogger,
): PlayerTierSetService {
  const stats = ports.gamePlayerStats;
  return new PlayerTierSetService({
    finalBoxScores: new FinalBoxScoreWait({ now: systemClock, stats, sportLeagues: ports.sportLeagues, providers: ports.providerSettings, jobs: options.jobs, findings: options.findings, tuning: options.boxScoreWait }),
    stats,
    sportLeagues: ports.sportLeagues,
    platformTierProfiles: ports.platformTierProfiles,
    sportEvents: ports.sportEvents,
    playerSets: ports.playerTierSets,
    eventGames: createEventGamesReader(ports),
    participants: ports.participants,
    ratings: ports.fieldRatings,
    now: systemClock,
    domainEvents: options.domainEvents,
    logger,
  });
}

/** The step every result writer takes before changing a result in a slot that may have settled (18.B). */
function createSettledSlotCorrections(
  ports: { readonly contests: Pick<ContestRepository, 'findSquaresOnGames'>; readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots'> },
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  logger?: FastifyBaseLogger,
): SettledSlotCorrections {
  return new SettledSlotCorrections({ slots: ports.slotStatuses, contests: ports.contests, findings, logger });
}

/** Stroke-play round results, from the feed and the test-event admin (#2008). */
export function createStrokePlayResultService(
  ports: FieldResultPorts & {
    readonly contests: Pick<ContestRepository, 'findSquaresOnGames'>;
    readonly fieldGames: Pick<FieldGameRepository, 'applyResults' | 'findResults' | 'findRoundGame' | 'findRoundGameById' | 'findRoundGamesByIds' | 'findSideResults' | 'findStandings' | 'findStandingsOfRows' | 'hasFeedFinal' | 'hasUndecidedRounds'>;
    readonly participantProviderMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent'>;
    readonly slotKindDefinitions: SlotKindDefinitionReader;
    readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots'>;
    readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findById' | 'findBySportEvent'>;
    readonly sportEventRounds: Pick<SportEventRoundRepository, 'findByNumber' | 'findBySportEvent' | 'findIdByNumber'>;
    readonly sportEvents: Pick<SportEventRepository, 'findScoringFamily' | 'findSport' | 'lockForWrite'>;
  },
  /** Where a round changed after its slot completed is raised (18.B). */
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  /** The event's derived facts, written with a root admin's round scores (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite'>,
  logger?: FastifyBaseLogger,
): StrokePlayResultService {
  return new StrokePlayResultService({
    now: systemClock,
    events: ports.sportEvents,
    rounds: ports.sportEventRounds,
    field: ports.sportEventParticipants,
    mappings: ports.participantProviderMappings,
    fieldGames: ports.fieldGames,
    overrides: ports.adminOverrides,
    scoringFamilyDefinitions: ports.scoringFamilyDefinitions,
    eventRows: ports.sportEvents,
    derivations,
    settledSlots: createSettledSlotCorrections(ports, findings, logger),
    logger,
  });
}

/** A finish-position event's results: the admin's finishing order (#622) and the feed's race sessions (#2045). */
export function createRaceResultService(
  ports: FieldResultPorts & {
    readonly contests: Pick<ContestRepository, 'findSquaresOnGames'>;
    readonly fieldGames: Pick<FieldGameRepository, 'applyResults' | 'findResults' | 'findStandings'>;
    readonly participantProviderMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent'>;
    readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots'>;
    readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
    readonly sportEventRounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
    readonly sportEvents: Pick<SportEventRepository, 'findRowById' | 'findScoringFamily' | 'findSport' | 'lockForWrite'>;
    readonly playedSessions: EventPorts['playedSessions'];
  },
  /** Where a finishing order changed after its slot completed is raised (18.B). */
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  /** The event's derived facts, written with a root admin's finishing order (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite'>,
  logger?: FastifyBaseLogger,
): RaceResultService {
  return new RaceResultService({
    now: systemClock,
    events: ports.sportEvents,
    field: ports.sportEventParticipants,
    mappings: ports.participantProviderMappings,
    fieldGames: ports.fieldGames,
    overrides: ports.adminOverrides,
    rounds: ports.sportEventRounds,
    playedSessions: ports.playedSessions,
    scoringFamilyDefinitions: ports.scoringFamilyDefinitions,
    eventRows: ports.sportEvents,
    derivations,
    settledSlots: createSettledSlotCorrections(ports, findings, logger),
    logger,
  });
}

/** What a slot's tiebreaker game is decided on (#2048), joined over the owners of its facts. */
export function createSlotTiebreakerReader(ports: Pick<EventPorts, 'leaguePollSizes' | 'slotTiebreakers' | 'sportLeagueSeasons' | 'weekPolls'>): SlotTiebreakerReader {
  return new SlotTiebreakerReader({ slots: ports.slotTiebreakers, seasons: ports.sportLeagueSeasons, leaguePollSizes: ports.leaguePollSizes, weekPolls: ports.weekPolls });
}

/** An event's bracket of matches (#698), for an event whose sport plays one. */
export function createSportEventBracketService(
  ports: Pick<EventPorts, 'adminOverrides' | 'bracketSeats' | 'championshipYears' | 'contestEntryRoundMatchPredictions' | 'contests' | 'slotKindDefinitions' | 'slotTiebreakers' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'slotResultsBatch' | 'sportEventRounds' | 'sportEvents' | 'lockRules'>,
  domainEvents: Pick<DomainEvents, 'collect'>,
  derivations: SportEventBracketServiceDeps['derivations'],
  logger?: FastifyBaseLogger,
): SportEventBracketService {
  return new SportEventBracketService({
    years: ports.championshipYears,
    now: systemClock,
    sportEvents: ports.sportEvents,
    rounds: ports.sportEventRounds,
    field: ports.sportEventParticipants,
    matches: ports.sportEventRoundMatches,
    eventGames: createEventGamesReader(ports),
    gameResults: createGameResultsReader(ports),
    eventRows: ports.sportEvents,
    seats: ports.bracketSeats,
    slotKinds: ports.slotKindDefinitions,
    predictions: ports.contestEntryRoundMatchPredictions,
    contests: ports.contests,
    domainEvents,
    derivations,
    lockRules: ports.lockRules,
    held: { overrides: ports.adminOverrides, tiebreakers: ports.slotTiebreakers },
    logger,
  });
}

export interface SportEventServices {
  sportEvents: SportEventService;
  rounds: SportEventRoundService;
  bracket: SportEventBracketService;
  tiers: SportEventTierService;
  field: SportEventParticipantService;
  strokePlayResults: StrokePlayResultService;
  raceResults: RaceResultService;
  matchResults: MatchResultService;
  /** A root admin's line for one side of one Game: its periods and final, on a test event or as a correction over the feed on a synced one (#3284). */
  sideLineEntries: GameSideLineEntry;
  golfRoundEntries: GolfRoundEntry;
  /** A root admin's result for one runner (#3284), held over the feed on a synced event. */
  raceResultEntries: RaceResultEntry;
  /** A root admin's stats for one player in one Game: on a test event, or each a correction or fill over the feed on a real one (#3284). */
  boxScoreStatEntries: BoxScoreStatEntry;
  /** A root admin's place for one field row in its event (#3284), held over the feed's stated place. */
  placeEntries: FieldRowPlaceEntry;
  /** A root admin's kickoff for a synced Game whose feed sent none, or its day only (#3066). */
  kickoffEntries: RootAdminKickoffEntry;
  /** A Season slot's start, entered where its feed sends none and no Game can carry one (#3498). */
  seasonSlotStarts: SeasonSlotStartService;
  /** A root admin's poll for a week whose feed sent none (#3898). */
  weekPollFills: WeekPollFillService;
  /** A root admin's status for one single game: calling it off, on a test event or as a correction over the feed on a synced one (#3284). */
  gameStatusEntries: GameStatusEntry;
  /** A root admin's call-off of one round, through its scoring family's owner, on a test event or as corrections over the feed on a synced one (#3700). */
  roundCallOffs: RoundCallOffEntry;
  /** An event's results with each value's source (#3284), for a root admin's page. */
  eventResults: EventResultsReader;
  /** Each scoring family's owner of a called-off round and of a Game's status, or null where its feed path has none (#3700). */
  roundCallOffOwners: RoundCallOffOwners;
  sportLeagues: SportLeagueService;
  /** A synced league's event's games from its provider (#1728). */
  providerGames: ProviderGameSlateService;
  /** The customer contests on an event, for the root admin (#1889). */
  contests: SportEventContestService;
  /** A postseason's Season bracket seats (#2182): the feed's and a root admin's one writer. */
  seats: BracketSeatService;
  /** A test event's series Games (#2031), through the feed's own Game write. */
  /** A root admin's entry of an event's own name and venue, and their one writer (#3285). */
  eventFacts: EventFactEntries;
}

export function createMatchResultService(
  ports: {
    readonly contests: Pick<ContestRepository, 'findSquaresOnGames'>;
    readonly slotKindDefinitions: SlotKindDefinitionReader;
    readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots'>;
    readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'applyResults' | 'findMatchResults' | 'findResultsByGameIds' | 'findResultsBySportEvent' | 'findResultsInRound' | 'saveGamePeriodScores'>;
    readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'applySync' | 'findBySportEvent'>;
    readonly sportEvents: Pick<SportEventRepository, 'findBracketSyncTarget' | 'lockForWrite'>;
  },
  /** What follows each result and score (#1946), contests going live included (#2914). */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>,
  /** Where a result corrected after its slot completed is raised (18.B). */
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  /** The event's derived facts, written with a root admin's result or cancel (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterResults'>,
  /** When a result is recorded: the system clock in the app. */
  now: Clock,
  logger?: FastifyBaseLogger,
): MatchResultService {
  return new MatchResultService({
    now,
    sportEvents: ports.sportEvents,
    matches: ports.sportEventRoundMatches,
    games: ports.sportEventRoundMatchGames,
    slotKinds: ports.slotKindDefinitions,
    domainEvents,
    eventRows: ports.sportEvents,
    derivations,
    settledSlots: createSettledSlotCorrections(ports, findings, logger),
    logger,
  });
}

/**
 * What a provider's game scores are written with (#1496): the admin's own result path, on the
 * app's own event lifecycle and handler map, so a result starts contests past their cutoff with
 * their "Contest is live" email and settles the squares contests on its game (#1954).
 */
export function createGameScoreWriterDeps(
  ports: FieldResultPorts & {
    readonly contests: Pick<ContestRepository, 'findSquaresOnGames'>;
    readonly participantProviderMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent'>;
    readonly slotKindDefinitions: SlotKindDefinitionReader;
    readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots'>;
    readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findByIds'>;
    readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'applySync' | 'findBySportEvent' | 'findGameIdsByProviderExternalIds' | 'findGamesHeldElsewhere'>;
    readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'applyResults' | 'applyStatuses' | 'findMatchResults' | 'findResultsByGameIds' | 'findResultsBySportEvent' | 'findResultsInRound' | 'saveGamePeriodScores'>;
    readonly sportEvents: Pick<SportEventRepository, 'findBracketSyncTarget' | 'lockForWrite'>;
  },
  providerCode: ProviderCode,
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll' | 'collectResults'>,
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  /** The event's derived facts: the score publisher runs them once after the batch, so the feed's results write none of their own. */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterResults'>,
  logger?: FastifyBaseLogger,
): GameScoreWriterDeps {
  return {
    now: systemClock,
    providerCode,
    matches: ports.sportEventRoundMatches,
    games: ports.sportEventRoundMatchGames,
    eventParticipants: ports.sportEventParticipants,
    mappings: ports.participantProviderMappings,
    results: createMatchResultService(ports, domainEvents, findings, derivations, systemClock, logger),
    overrides: ports.adminOverrides,
    settledSlots: createSettledSlotCorrections(ports, findings, logger),
    domainEvents,
    logger,
  };
}

/** The event's games as every module asks about them (#3964). It alone reads a shape or a schedule from the match port; a result is `createGameResultsReader`'s. Other services hold the port to write, and the two result writers also read through it the results they compare. */
export function createEventGamesReader(ports: { readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'countBySportEvents' | 'countWeekGamesBySportEvents' | 'findGameLocks' | 'findGameTimes' | 'findMovedToSlots' | 'findNextSquaresLocks' | 'findPostponedOrMoved' | 'findRoundCompletedAt' | 'findScheduledGames' | 'findSchedulesByMatchIds' | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSeatedFieldRowIds' | 'findShapeAtPlace' | 'findShapesBySportEvents' | 'findShapesInSeasonSlots' | 'findSlotsStillToLock' | 'findSlotsWithMatchupsKnown' | 'findSquaresGameSlot' | 'findSquaresGames' | 'findParticipantsInSeasonSlots'>; readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsBySportEvent' | 'findProviderIdsHeldElsewhere'> }): EventGamesReader {
  return new EventGamesReader({ matches: ports.sportEventRoundMatches, games: ports.sportEventRoundMatchGames });
}

/** A Game's score as other modules ask about it (#4052): one slot's results, the Games a row names, or the one match an edit changed. */
export function createGameResultsReader(ports: { readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'findGameInEvent' | 'findMatchResults' | 'findResultsByGameIds' | 'findResultsInSeasonSlot' | 'roundHoldsPeriodScore'>; readonly slotResultsBatch: SlotResultsBatchRepository }): GameResultsReader {
  return new GameResultsReader({ matches: ports.sportEventRoundMatches, slotsBatch: ports.slotResultsBatch });
}

/** The event's field as the contest and email readers read it, one read per question (#3985). */
export function createEventFieldReader(ports: {
    readonly eventSetSlots: EventPorts['eventSetSlots'];
    readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findBracketTeams' | 'findFieldsForEvents' | 'findHighestStartedRound' | 'findPickedRows' | 'findPlayerFieldForEvent' | 'findRoundProgress' | 'findScoringFields' | 'findScoringPlayers'>;
    readonly sportEvents: Pick<SportEventRepository, 'findAllWithMatchFormats' | 'findWithMatchFormats'>;
  }): EventFieldReader {
  return new EventFieldReader({
    setSlots: ports.eventSetSlots,
    sportEvents: ports.sportEvents,
    field: ports.sportEventParticipants,
  });
}

/** The event's field as the event screens read it and the root admin writes it. */
export function createSportEventParticipantService(
  ports: Pick<EventPorts, 'adminOverrides' | 'championshipYears' | 'contests' | 'eventSetSlots' | 'participants' | 'sportEventContests' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents'>,
  /** The event's derived facts (#3111): a field write's new results version (#3113). */
  derivations: SportEventParticipantServiceDeps['derivations'],
  /** The feed's player field rows write, over the app's client until #3004's B4c moves it behind a port. */
  playerFieldRows: SportEventParticipantServiceDeps['playerFieldRows'],
  /** Raises the warning on an override whose field row the seats drop (#3499). */
  findings: SportEventParticipantServiceDeps['findings'],
  /** What follows a field row changing (#3895): an event page's offer reads the field. */
  domainEvents: SportEventParticipantServiceDeps['domainEvents'],
  logger?: FastifyBaseLogger,
): SportEventParticipantService {
  return new SportEventParticipantService({
    years: ports.championshipYears,
    now: systemClock,
    findings,
    sportEvents: ports.sportEvents,
    overrides: ports.adminOverrides,
    entries: new AdminOverrideEntries({ overrides: ports.adminOverrides, years: ports.championshipYears }),
    field: ports.sportEventParticipants,
    eventContests: ports.sportEventContests,
    eventGames: createEventGamesReader(ports),
    tiers: ports.sportEventSlotTiers,
    setSlots: ports.eventSetSlots,
    valuations: ports.sportEventSlotParticipantValuations,
    contests: ports.contests,
    derivations,
    eventRows: ports.sportEvents,
    playerFieldRows,
    domainEvents,
    logger,
  });
}

/**
 * `lifecycle` is the status-change path the release action and an event edit go through: the
 * app's own, so they run on the same instance as every other transition, with its follow-ups.
 */
export function createSportEventServices(
  ports: Pick<EventPorts, 'eventPages' | 'cups' | 'eventSeasons' | 'slotKindDefinitions' | 'scoringFamilyDefinitions' | 'playedSessions' | 'slotStartTargets' | 'adminOverridePlaces' | 'adminOverrides' | 'bracketSeats' | 'eventBracketSeats' | 'eventSetSlots' | 'eventLocks' | 'lockRules' | 'championshipYears' | 'clutchCardOfferings' | 'contestSetups' | 'contestEntryRoundMatchPredictions' | 'contests' | 'emailMessages' | 'fieldGames' | 'gamePlayerStats' | 'participantProviderMappings' | 'participants' | 'platformLockProfiles' | 'pricingProfileDefinitions' | 'platformRatingProfiles' | 'platformScoringProfiles' | 'platformTierProfiles' | 'fieldRatings' | 'leaguePollSizes' | 'weekPollWriter' | 'weekPolls' | 'providerSettings' | 'providerDefinitionMappings' | 'providerRemap' | 'providerSyncFindings' | 'slotResultsBatch' | 'seasonSlotSeats' | 'syncSlots' | 'seatPickVoids' | 'slotPlayWriter' | 'slotStatuses' | 'slotTiebreakers' | 'sportEventContests' | 'sportEventParticipants' | 'sportEventRoundMatchGames' | 'sportEventRoundMatches' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'slotPlays' | 'sportEvents' | 'sportLeagueSeasons' | 'sportLeagues' | 'sportLeagueSyncs' | 'sports' | 'playerPickContests' | 'leagues'>,
  logger: FastifyBaseLogger | undefined,
  /** The app's one tier service (#3004): contests, selections and the event admin read tiers through it. */
  tiers: SportEventTierService,
  lifecycle: EventLifecycleService,
  /** What follows each results, field or game write (#1946): the app's one map, built in index.ts. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll' | 'collectResults'>,
  /** Where an event's bracket seat findings are raised (#2182): the app's one findings service. */
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent' | 'resolveCompetitionValuesExceptOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides' | 'raiseOfProvider' | 'raiseUnmappedParticipants' | 'resolveMovedSubjectsOfProvider' | 'resolveOfEventValuesOfProvider' | 'checkEvent' | 'resolveOfEventAndMatch' | 'resolveOfSeasonSlot'>,
  /** EMAIL_CONFIG as it stands: how long a feed's next move of an event waits to tell members again (#1735). */
  readEmailConfig: () => Pick<EmailConfig, 'rescheduleNoticeGapHours'>,
  /**
   * The provider leagues a sport league's event sync may name, and which providers run here (ADR
   * 0011, #1997). Pass the app's lookup wherever a sport league is updated; omitted, there are none,
   * so turning a league's sync on is refused.
   */
  providers: SportDataProviderLookup = NO_PROVIDERS,
  /**
   * Where a root admin's load of a Season's playoff seeds reads the league's provider (#2182,
   * 10h.2c.4): the app's reader over its running providers. Omitted, none runs here, so a load is
   * refused as the sync's read would be.
   */
  providerSeeds: Pick<ProviderSeasonScheduleReader, 'listPlayoffSeeds'>,
  /** The feed's player field rows write (see createSportEventParticipantService). */
  playerFieldRows: SportEventParticipantServiceDeps['playerFieldRows'],
  /** The event's derived facts, written in the unit of work of each write that moves them (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterSlotStartEntered' | 'afterResults' | 'writeAndDerive'>,
  /** Whether this environment allows made-up test data (`allowsTestData`, #3282): a test slot is made only where it does. */
  allowsTestData: boolean,
  /**
   * The app's one scorer of players' Game points and the jobs' unit of work: a root admin's stats
   * are scored as the feed's are (#3118, #3284), and a field sync's refused games, or an events
   * sync's refused event update, undo only their own writes (#3061, #3069).
   */
  boxScoreScoring: Pick<GamePlayerStatWriterOptions, 'scores' | 'unitOfWork'>,
  /** The app's slot Re-settles (18.B): what a root admin's entry of a result is followed by, and whether a closed year refuses it (#3284). */
  entryResettles: AdminEntryConsequencesDeps['resettles'],
  /** The write routes' unit of work, for a root admin's write that reads the provider first and opens its own (#3005). */
  routeUnitOfWork: UnitOfWork,
  /** The app's one lock-time service: what a sport league's new lock profile moves (#3080). */
  lockTimes: Pick<LockTimeService, 'lockProfileChange'>,
): SportEventServices {
  const sportLeagues = ports.sportLeagues;
  const events = ports.sportEvents;

  const rounds = new SportEventRoundService({ years: ports.championshipYears, rounds: ports.sportEventRounds, logger });
  const bracket = createSportEventBracketService(ports, domainEvents, derivations, logger);
  const seats = new BracketSeatService({
    years: ports.championshipYears,
    now: systemClock,
    seats: ports.bracketSeats,
    eventSeats: ports.eventBracketSeats,
    slotSeats: ports.seasonSlotSeats,
    slotPlayWriter: ports.slotPlayWriter,
    seatPickVoids: ports.seatPickVoids,
    field: ports.sportEventParticipants,
    eventGames: createEventGamesReader(ports),
    fieldWriter: createSportEventParticipantService(ports, derivations, playerFieldRows, findings, domainEvents, logger),
    findings,
    providerSeeds,
    unitOfWork: routeUnitOfWork,
    derivations,
    domainEvents,
    eventRows: ports.sportEvents,
    sportEvents: events,
    logger,
  });
  const overrideEntries = new AdminOverrideEntries({ overrides: ports.adminOverrides, years: ports.championshipYears });
  const eventFacts = new EventFactEntries({ sportEvents: events, overrides: ports.adminOverrides, entries: overrideEntries, domainEvents, now: systemClock });
  const sportEventService = new SportEventService({
    years: ports.championshipYears,
    now: systemClock,
    eventRows: ports.sportEvents,
    eventFacts,
    // The sync's one writer of slot dates (#3884), as the derivations' dates step is.
    slotDates: new SeasonSlotDatesService({ seasons: ports.sportLeagueSeasons, slotPlays: ports.slotPlays, slotPlayWriter: ports.slotPlayWriter, bracketSeats: ports.bracketSeats, domainEvents, overrides: ports.adminOverrides, findings, now: systemClock, ...(logger !== undefined && { logger }) }),
    overrides: ports.adminOverrides,
    findings,
    sportEvents: events,
    unitOfWork: boxScoreScoring.unitOfWork,
    derivations,
    sportLeagues,
    templates: ports.contestSetups,
    seasons: ports.sportLeagueSeasons,
    playedSessions: ports.playedSessions,
    syncSlots: ports.syncSlots,
    slotNamePatterns: ports.providerDefinitionMappings,
    rounds,
    tiers,
    bracket,
    releaseFacts: new EventReleaseFactsReader({ setups: ports.contestSetups, seasons: ports.eventSeasons }),
    bracketSeats: ports.bracketSeats,
    eventContests: ports.sportEventContests,
    seats,
    lifecycle,
    contests: ports.contests,
    rescheduleNotices: new RescheduleNoticeGap({ messages: ports.emailMessages, readConfig: readEmailConfig, now: systemClock }),
    domainEvents,
    logger,
  });
  const matchResults = createMatchResultService(ports, domainEvents, findings, derivations, systemClock, logger);
  // The one step every result entry route takes for a settled slot (#3284): answered with the Re-settle it is followed by. The entry's lock refuses a closed year's first (`AdminOverrideEntries.lockFor`).
  const entryConsequences = new AdminEntryConsequences({ slots: ports.slotStatuses, contests: ports.contests, resettles: entryResettles, events: ports.sportEvents, findings });
  // The feed's one box score writer, over the same repository: a root admin's stats (#3284) go through it.
  const boxScoreWriter = new GamePlayerStatWriter({ stats: ports.gamePlayerStats, mappings: ports.participantProviderMappings, playerPickContests: ports.playerPickContests, ...boxScoreScoring, overrides: ports.adminOverrides, findings });
  const strokePlayResults = createStrokePlayResultService(ports, findings, derivations, logger);
  // Each family's owner of a called-off round: a family whose feed path has none declares null (#3700).
  const roundCallOffOwners: RoundCallOffOwners = {
    [ScoringFamily.HEAD_TO_HEAD]: matchResults,
    [ScoringFamily.STROKE_PLAY]: strokePlayResults,
    [ScoringFamily.FINISH_POSITION]: null,
  };
  const raceResults = createRaceResultService(ports, findings, derivations, logger);
  return {
    eventFacts,
    rounds,
    tiers,
    bracket,
    sportEvents: sportEventService,
    contests: new SportEventContestService({ sportEvents: sportEventService, reader: ports.sportEventContests, leagues: ports.leagues }),
    field: createSportEventParticipantService(ports, derivations, playerFieldRows, findings, domainEvents, logger),
    providerGames: new ProviderGameSlateService({
      sportEvents: events,
      eventSeasons: ports.eventSeasons,
      derivations,
      unitOfWork: boxScoreScoring.unitOfWork,
      eventGames: createEventGamesReader(ports),
      games: ports.sportEventRoundMatchGames,
      field: ports.sportEventParticipants,
      mappings: ports.participantProviderMappings,
      seats,
      bracket,
      rounds,
      overrides: ports.adminOverrides,
      findings,
      now: systemClock,
      domainEvents,
      logger,
    }),
    seats,
    strokePlayResults,
    raceResults,
    matchResults,
    raceResultEntries: new RaceResultEntry({
      sportEvents: events,
      results: raceResults,
      fieldGames: ports.fieldGames,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      consequences: entryConsequences,
      now: systemClock,
      logger,
    }),
    golfRoundEntries: new GolfRoundEntry({
      sportEvents: events,
      rounds: strokePlayResults,
      fieldGames: ports.fieldGames,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      eventRounds: ports.sportEventRounds,
      consequences: entryConsequences,
      now: systemClock,
      logger,
    }),
    placeEntries: new FieldRowPlaceEntry({
      years: ports.championshipYears,
      sportEvents: events,
      field: ports.sportEventParticipants,
      fieldGames: ports.fieldGames,
      scoringFamilyDefinitions: ports.scoringFamilyDefinitions,
      places: strokePlayResults,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      now: systemClock,
      logger,
    }),
    boxScoreStatEntries: new BoxScoreStatEntry({
      sportEvents: events,
      stats: ports.gamePlayerStats,
      participants: ports.participants,
      sportLeagues: ports.sportLeagueSyncs,
      writer: boxScoreWriter,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      consequences: entryConsequences,
      now: systemClock,
      logger,
    }),
    sideLineEntries: new GameSideLineEntry({
      sportEvents: events,
      results: matchResults,
      gameResults: createGameResultsReader(ports),
      eventGames: createEventGamesReader(ports),
      games: ports.sportEventRoundMatchGames,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      consequences: entryConsequences,
      now: systemClock,
      logger,
    }),
    gameStatusEntries: new GameStatusEntry({
      sportEvents: events,
      results: matchResults,
      eventGames: createEventGamesReader(ports),
      contests: ports.contests,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      consequences: entryConsequences,
      now: systemClock,
      logger,
    }),
    roundCallOffOwners,
    eventResults: new EventResultsReader({
      sportEvents: events,
      slotKinds: ports.slotKindDefinitions,
      years: ports.championshipYears,
      matches: ports.sportEventRoundMatches,
      rounds: ports.sportEventRounds,
      gameResults: createGameResultsReader(ports),
      fieldGames: ports.fieldGames,
      fieldRows: ports.sportEventParticipants,
      overrides: ports.adminOverrides,
      scoringFamilies: ports.scoringFamilyDefinitions,
    }),
    roundCallOffs: new RoundCallOffEntry({
      years: ports.championshipYears,
      sportEvents: events,
      rounds: ports.sportEventRounds,
      owners: roundCallOffOwners,
      contests: ports.contests,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      now: systemClock,
      logger,
    }),
    kickoffEntries: new RootAdminKickoffEntry({
      sportEvents: events,
      eventGames: createEventGamesReader(ports),
      bracket,
      derivations,
      games: ports.sportEventRoundMatchGames,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      domainEvents,
      now: systemClock,
      logger,
    }),
    seasonSlotStarts: new SeasonSlotStartService({
      years: ports.championshipYears,
      seasons: ports.sportLeagueSeasons,
      slotPlays: ports.slotPlays,
      slotTargets: ports.slotStartTargets,
      eventLocks: ports.eventLocks,
      eventContests: ports.sportEventContests,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      eventRows: ports.sportEvents,
      derivations,
      domainEvents,
      now: systemClock,
      logger,
    }),
    weekPollFills: new WeekPollFillService({
      years: ports.championshipYears,
      seasons: ports.sportLeagueSeasons,
      slotPlays: ports.slotPlays,
      pollSizes: ports.leaguePollSizes,
      polls: ports.weekPolls,
      writer: ports.weekPollWriter,
      rankedContests: ports.contests,
      participants: ports.participants,
      eventContests: ports.sportEventContests,
      overrides: ports.adminOverrides,
      entries: overrideEntries,
      eventRows: ports.sportEvents,
      findings,
      derivations,
      now: systemClock,
      logger,
    }),
    sportLeagues: buildSportLeagueService(ports, logger, providers, allowsTestData, lockTimes, domainEvents),
  };
}

/** The sport league admin's service: its settings, its sync switch and its rankings. */
function buildSportLeagueService(
  ports: Pick<EventPorts, 'eventPages' | 'cups' | 'adminOverridePlaces' | 'adminOverrides' | 'bracketSeats' | 'championshipYears' | 'clutchCardOfferings' | 'contestSetups' | 'participants' | 'platformLockProfiles' | 'pricingProfileDefinitions' | 'platformRatingProfiles' | 'platformScoringProfiles' | 'contests' | 'platformTierProfiles' | 'providerDefinitionMappings' | 'providerRemap' | 'providerSettings' | 'providerSyncFindings' | 'slotPlays' | 'sportEventContests' | 'sportEvents' | 'sportLeagueSeasons' | 'sportLeagues' | 'sportLeagueSyncs' | 'sports'>,
  logger: FastifyBaseLogger | undefined,
  /** The provider leagues a sport league's event sync may name (domain-model-concepts §1 *The sync owns events*, #1997). */
  providers: SportDataProviderLookup,
  allowsTestData: boolean,
  lockTimes: Pick<LockTimeService, 'lockProfileChange'>,
  domainEvents: Pick<DomainEvents, 'collect'>,
): SportLeagueService {
  return new SportLeagueService({ now: systemClock,
    years: ports.championshipYears,
    allowsTestData,
    lockTimes,
    domainEvents,
    sports: ports.sports,
    sportLeagues: ports.sportLeagues,
    sportLeagueSyncs: ports.sportLeagueSyncs,
    sportEvents: ports.sportEvents,
    sportEventContests: ports.sportEventContests,
    participants: ports.participants,
    templates: ports.contestSetups,
    bracketSeats: ports.bracketSeats,
    eventPages: ports.eventPages,
    cups: ports.cups,
    definitionMappings: ports.providerDefinitionMappings,
    seasons: ports.sportLeagueSeasons,
    slotPlays: ports.slotPlays,
    providers,
    platformTierProfiles: ports.platformTierProfiles,
    pricingProfileDefinitions: ports.pricingProfileDefinitions,
    platformScoringProfiles: ports.platformScoringProfiles,
    platformRatingProfiles: ports.platformRatingProfiles,
    platformLockProfiles: ports.platformLockProfiles,
    findings: ports.providerSyncFindings,
    remapRuns: ports.providerRemap,
    rankedContests: ports.contests,
    providerPollSizes: ports.providerSettings,
    overrides: ports.adminOverrides,
    overridePlaces: ports.adminOverridePlaces,
    clutchCards: ports.clutchCardOfferings,
    logger,
  });
}

/**
 * The one place a sport event's status changes, with its contest side effects on ports (#247).
 * Settlement and the template contests a release joins are passed in rather than built here: the
 * contest modules build them from this one.
 */
export function createEventLifecycleService(
  ports: Pick<EventPorts, 'backgroundJobs' | 'contests' | 'slotStatuses' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents'>,
  options: {
    /** What follows a status change or a moved start (#1946): the app's one map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach' | 'collectAll'>;
    logger?: FastifyBaseLogger;
    contestSettlement: FinishedSportEventSettlement;
    /** Where a settle's item queues what it waits on: a go-live job, a box score read (18.A, #4552). */
    jobs: EventSettlementDeps['jobs'];
    /** Where a draft field contest that can never open is raised (#2015). */
    findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent' | 'resolveCompetitionValuesExceptOfProvider'>;
    /** Where the go-live job queues itself again at the next contest's cutoff (#2927). */
    goLiveJobs: EventLifecycleContestDeps['goLiveJobs'];
    /** The clock its jobs read once at their start; the wall clock unless a caller names another (#3082). */
    now: Clock;
    /** How soon a settle job looks again for a contest not live yet. */
    goLiveRecheckMs: number;
  },
): EventLifecycleService {
  return new EventLifecycleService(
    {
      contests: ports.contests,
      eventGames: createEventGamesReader(ports),
      findings: options.findings,
      goLiveJobs: options.goLiveJobs,
    },
    ports.sportEvents,
    options.domainEvents,
    { contestSettlement: options.contestSettlement, jobs: options.jobs, activeJobs: ports.backgroundJobs, slots: ports.slotStatuses },
    options.now,
    options.goLiveRecheckMs,
    options.logger,
  );
}
