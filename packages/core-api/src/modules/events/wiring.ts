/**
 * Builds the event-core services from their Prisma adapters (#236). Route modules and the
 * contest-side modules that read an event's tiers (selections, contests, contest management)
 * take their services from here, so each service is assembled in one place.
 */

import { systemClock, type Clock } from '../../core/clock';
import { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import type { PrismaClient } from '@prisma/client';
import { RootAdminKickoffEntry } from './root-admin-kickoff-entry';
import { RootAdminPeriodEntry } from './root-admin-period-entry';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { GamePlayerStatWriter } from '../ingestion/stats/game-player-stat-writer';
import { writePlayerFieldRows } from '../ingestion/persistence/player-field-rows';
import { PrismaGamePlayerStatRepository } from '../../adapters/prisma-game-player-stat-repository';
import { FinalBoxScoreWait, type FinalBoxScoreWaitDeps } from '../ingestion/stats/final-box-score-wait';
import { PrismaProviderSyncFindingRepository } from '../../adapters/prisma-provider-sync-finding-repository';
import { PrismaProviderRemapRepository } from '../../adapters/prisma-provider-remap-repository';
import { TestBoxScoreService } from './test-box-score-service';
import { TestSeriesGameService } from './test-series-game-service';
import { RescheduleNoticeGap } from './reschedule-notice-gap';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { FastifyBaseLogger } from 'fastify';
import {
  PrismaContestConfigurationRepository,
  PrismaPollRankReader,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestConfigTemplateRepository,
  PrismaContestRepository,
  PrismaEmailMessageRepository,
  PrismaParticipantProviderMappingRepository,
  PrismaParticipantRepository,
  PrismaPlatformPricingProfileRepository,
  PrismaPlatformRatingProfileRepository,
  PrismaPlatformScoringProfileRepository,
  PrismaPlayerRatingRepository,
  PrismaSportEventRoundMatchGameRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaFieldGameRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventSlotParticipantValuationRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventSlotTierRepository,
  PrismaSportLeagueRepository,
  PrismaSportRepository,
  PrismaPlatformTierProfileRepository,
  PrismaPlayerTierSetRepository,
} from '../../adapters';
import { StrokePlayResultService } from '../scoring-families/stroke-play/stroke-play-result-service';
import type { GameScoreWriterDeps } from '../scoring-families/head-to-head/game-score-writer';
import { RaceResultService } from '../scoring-families/finish-position/race-result-service';
import { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { eventStoresGolfRoundScores } from '../scoring-families/golf-round-scores';
import { eventStoresRaceResults } from '../scoring-families/race-results';
import { SportLeagueService, type SportDataProviderLookup } from '../sport-catalog/sport-league-service';
import { NO_PROVIDERS } from '../ingestion/provider-lookup';
import { EventLifecycleService, type EventLifecycleContestDeps, type EventSettlementDeps, type FinishedSportEventSettlement } from './event-lifecycle-service';
import type { DomainEvents } from '../domain-events';
import { SportEventService } from './service';
import { SportEventBracketService } from './sport-event-bracket-service';
import { ProviderGameSlateService } from './provider-game-slate';
import { ReadCache } from '../../core/read-cache';
import { readEventFieldCacheTtlMs, type EventFieldCache } from './event-field-cache';
import { SportEventParticipantService } from './sport-event-participant-service';
import { EventFieldReader } from './event-field-reader';
import { SportEventRoundService } from './sport-event-round-service';
import { SportEventContestService } from './sport-event-contest-service';
import { PrismaSportEventContestReader } from '../../adapters/prisma-sport-event-contest-reader';
import { PrismaSportLeagueSeasonRepository } from '../../adapters/prisma-sport-league-season-repository';
import { PrismaBracketSeatRepository } from '../../adapters/prisma-bracket-seat-repository';
import { PrismaSlotStatusRepository } from '../../adapters/prisma-slot-status-repository';
import { PrismaBackgroundJobRepository } from '../../adapters/prisma-background-job-repository';
import { SettledSlotCorrections } from '../scoring-families/settled-slot-corrections';
import { BracketSeatService } from './bracket-seat-service';
import { SportEventTierService } from './sport-event-tier-service';
import { PlayerTierSetService } from './player-tier-set-service';

export function createSportEventTierService(prisma: PrismaClient, logger?: FastifyBaseLogger): SportEventTierService {
  return new SportEventTierService({
    sportEvents: new PrismaSportEventRepository(prisma),
    tiers: new PrismaSportEventSlotTierRepository(prisma),
    valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    platformTierProfiles: new PrismaPlatformTierProfileRepository(prisma),
    platformPricingProfiles: new PrismaPlatformPricingProfileRepository(prisma),
    ratings: new PrismaPlayerRatingRepository(prisma),
    now: systemClock,
    logger,
  });
}

/** The builder of a league's due player tier sets (#2030), run by the BUILD_PLAYER_TIER_SETS job. */
export function createPlayerTierSetService(
  prisma: PrismaClient,
  options: {
    /** The box score reads a build waiting on its rated slot's final box scores asks for (#2688). */
    jobs: FinalBoxScoreWaitDeps['jobs'];
    /** Where a final box score overdue is raised (#2688). */
    findings: FinalBoxScoreWaitDeps['findings'];
  },
  logger?: FastifyBaseLogger,
): PlayerTierSetService {
  const stats = new PrismaGamePlayerStatRepository(prisma);
  return new PlayerTierSetService({
    finalBoxScores: new FinalBoxScoreWait({ now: systemClock, stats, jobs: options.jobs, findings: options.findings }),
    stats,
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    platformTierProfiles: new PrismaPlatformTierProfileRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    tiers: new PrismaSportEventSlotTierRepository(prisma),
    playerSets: new PrismaPlayerTierSetRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    ratings: new PrismaPlayerRatingRepository(prisma),
    now: systemClock,
    logger,
  });
}

/** The step every result writer takes before changing a result in a slot that may have settled (18.B). */
function createSettledSlotCorrections(
  prisma: PrismaClient,
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  logger?: FastifyBaseLogger,
): SettledSlotCorrections {
  return new SettledSlotCorrections({ slots: new PrismaSlotStatusRepository(prisma), contests: new PrismaContestRepository(prisma), findings, logger });
}

/** Stroke-play round results, from the feed and the test-event admin (#2008). */
export function createStrokePlayResultService(
  prisma: PrismaClient,
  domainEvents: Pick<DomainEvents, 'collect'>,
  /** Where a round changed after its slot completed is raised (18.B). */
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  logger?: FastifyBaseLogger,
): StrokePlayResultService {
  return new StrokePlayResultService({
    now: systemClock,
    events: new PrismaSportEventRepository(prisma),
    rounds: new PrismaSportEventRoundRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    mappings: new PrismaParticipantProviderMappingRepository(prisma),
    fieldGames: new PrismaFieldGameRepository(prisma),
    storesGolfRoundScores: eventStoresGolfRoundScores,
    domainEvents,
    settledSlots: createSettledSlotCorrections(prisma, findings, logger),
    logger,
  });
}

/** A finish-position event's results: the admin's finishing order (#622) and the feed's race sessions (#2045). */
export function createRaceResultService(
  prisma: PrismaClient,
  domainEvents: Pick<DomainEvents, 'collect'>,
  /** Where a finishing order changed after its slot completed is raised (18.B). */
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  logger?: FastifyBaseLogger,
): RaceResultService {
  return new RaceResultService({
    now: systemClock,
    events: new PrismaSportEventRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    mappings: new PrismaParticipantProviderMappingRepository(prisma),
    fieldGames: new PrismaFieldGameRepository(prisma),
    rounds: new PrismaSportEventRoundRepository(prisma),
    sessionTypes: new PrismaSportLeagueSeasonRepository(prisma),
    storesRaceResults: eventStoresRaceResults,
    domainEvents,
    settledSlots: createSettledSlotCorrections(prisma, findings, logger),
    logger,
  });
}

/** An event's bracket of matches (#698), for an event whose sport plays one. */
export function createSportEventBracketService(
  prisma: PrismaClient,
  domainEvents: Pick<DomainEvents, 'collect'>,
  logger?: FastifyBaseLogger,
): SportEventBracketService {
  return new SportEventBracketService({
    now: systemClock,
    sportEvents: new PrismaSportEventRepository(prisma),
    rounds: new PrismaSportEventRoundRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    seats: new PrismaBracketSeatRepository(prisma),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(prisma),
    contests: new PrismaContestRepository(prisma),
    domainEvents,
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
  /** A root admin's score at the end of a period, on a test event or as one-off remediation on a synced one (#2476). */
  periodEntries: RootAdminPeriodEntry;
  /** A root admin's kickoff for a synced Game whose feed sent none, or its day only (#3066). */
  kickoffEntries: RootAdminKickoffEntry;
  sportLeagues: SportLeagueService;
  /** A synced league's event's games from its provider (#1728). */
  providerGames: ProviderGameSlateService;
  /** The customer contests on an event, for the root admin (#1889). */
  contests: SportEventContestService;
  /** A postseason's Season bracket seats (#2182): the feed's and a root admin's one writer. */
  seats: BracketSeatService;
  /** A test event's box scores (#2031), through the feed's one box score writer. */
  testBoxScores: TestBoxScoreService;
  /** A test event's series Games (#2031), through the feed's own Game write. */
  testSeriesGames: TestSeriesGameService;
}

export function createMatchResultService(
  prisma: PrismaClient,
  /** What follows each result and score (#1946), contests going live included (#2914). */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>,
  /** Where a result corrected after its slot completed is raised (18.B). */
  findings: Pick<ProviderSyncFindingService, 'raise'>,
  logger?: FastifyBaseLogger,
): MatchResultService {
  return new MatchResultService({
    now: systemClock,
    sportEvents: new PrismaSportEventRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    domainEvents,
    settledSlots: createSettledSlotCorrections(prisma, findings, logger),
    logger,
  });
}

/**
 * What a provider's game scores are written with (#1496): the admin's own result path, on the
 * app's own event lifecycle and handler map, so a result starts contests past their cutoff with
 * their "Contest is live" email and settles the squares contests on its game (#1954).
 */
export function createGameScoreWriterDeps(
  prisma: PrismaClient,
  providerId: string,
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>,
  findings: Pick<ProviderSyncFindingService, 'raise' | 'waivedValuesOfSource'>,
  logger?: FastifyBaseLogger,
): GameScoreWriterDeps {
  return {
    now: systemClock,
    providerId,
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    games: new PrismaSportEventRoundMatchGameRepository(prisma),
    eventParticipants: new PrismaSportEventParticipantRepository(prisma),
    mappings: new PrismaParticipantProviderMappingRepository(prisma),
    results: createMatchResultService(prisma, domainEvents, findings, logger),
    findings,
    settledSlots: createSettledSlotCorrections(prisma, findings, logger),
    domainEvents,
    logger,
  };
}

/**
 * The fields this container read lately (#1163), one cache for every field service built here,
 * so every contest on an event shares its field. The events routes and ingestion forget an
 * event's field when they write to it.
 */
export const eventFieldCache: EventFieldCache = new ReadCache(readEventFieldCacheTtlMs(process.env));

/** The event's field as the contest and email readers read it, on the one field cache (#1163). */
export function createEventFieldReader(prisma: PrismaClient): EventFieldReader {
  return new EventFieldReader({
    now: systemClock,
    sportEvents: new PrismaSportEventRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    fieldCache: eventFieldCache,
  });
}

/** The event's field as the event admin screens read and write it, on the same field cache. */
export function createSportEventParticipantService(
  prisma: PrismaClient,
  domainEvents: Pick<DomainEvents, 'collect'>,
  logger?: FastifyBaseLogger,
): SportEventParticipantService {
  return new SportEventParticipantService({
    now: systemClock,
    sportEvents: new PrismaSportEventRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    tiers: new PrismaSportEventSlotTierRepository(prisma),
    valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
    fieldCache: eventFieldCache,
    domainEvents,
    playerFieldRows: (input) => writePlayerFieldRows(prisma, input, domainEvents),
    logger,
  });
}

/**
 * `lifecycle` is the status-change path the release action and an event edit go through: the
 * app's own, so they run on the same instance as every other transition, with its follow-ups.
 */
export function createSportEventServices(
  prisma: PrismaClient,
  logger: FastifyBaseLogger | undefined,
  lifecycle: EventLifecycleService,
  /** What follows each results, field or game write (#1946): the app's one map, built in index.ts. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>,
  /** Where an event's bracket seat findings are raised (#2182): the app's one findings service. */
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent' | 'resolveLeagueValuesOfProvider' | 'holdGamePeriodsForRootAdmin' | 'holdGameKickoffForRootAdmin' | 'enteredKickoffsOf' | 'enteredKickoffValuesOfSource' | 'releaseEnteredKickoffsOfSource' | 'raiseOfSource' | 'raiseUnmappedParticipants' | 'resolveMovedSubjectsOfSource' | 'resolveOfEventValuesOfSource'>,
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
  providerSeeds: Pick<ProviderSeasonScheduleReader, 'listPlayoffSeeds'> = new ProviderSeasonScheduleReader(prisma),
): SportEventServices {
  const sports = new PrismaSportRepository(prisma);
  const sportLeagues = new PrismaSportLeagueRepository(prisma);
  const events = new PrismaSportEventRepository(prisma);

  const rounds = new SportEventRoundService({ rounds: new PrismaSportEventRoundRepository(prisma), logger });
  const tiers = createSportEventTierService(prisma, logger);
  const bracket = createSportEventBracketService(prisma, domainEvents, logger);
  const seats = new BracketSeatService({
    now: systemClock,
    seats: new PrismaBracketSeatRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    fieldWriter: createSportEventParticipantService(prisma, domainEvents, logger),
    findings,
    providerSeeds,
    domainEvents,
    logger,
  });
  const sportEventService = new SportEventService({
    now: systemClock,
    sportEvents: events,
    sportLeagues,
    sports,
    templates: new PrismaContestConfigTemplateRepository(prisma),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    rounds,
    tiers,
    bracket,
    seats,
    lifecycle,
    contests: new PrismaContestRepository(prisma),
    rescheduleNotices: new RescheduleNoticeGap({ messages: new PrismaEmailMessageRepository(prisma), readConfig: readEmailConfig, now: systemClock }),
    domainEvents,
    logger,
  });
  const matchResults = createMatchResultService(prisma, domainEvents, findings, logger);
  return {
    rounds,
    tiers,
    bracket,
    sportEvents: sportEventService,
    contests: new SportEventContestService({ sportEvents: sportEventService, reader: new PrismaSportEventContestReader(prisma) }),
    field: createSportEventParticipantService(prisma, domainEvents, logger),
    providerGames: new ProviderGameSlateService({
      sportEvents: events,
      matches: new PrismaSportEventRoundMatchRepository(prisma),
      games: new PrismaSportEventRoundMatchGameRepository(prisma),
      field: new PrismaSportEventParticipantRepository(prisma),
      mappings: new PrismaParticipantProviderMappingRepository(prisma),
      seats,
      bracket,
      rounds,
      findings,
      domainEvents,
      logger,
    }),
    seats,
    strokePlayResults: createStrokePlayResultService(prisma, domainEvents, findings, logger),
    raceResults: createRaceResultService(prisma, domainEvents, findings, logger),
    matchResults,
    periodEntries: new RootAdminPeriodEntry({
      sportEvents: events,
      results: matchResults,
      games: new PrismaSportEventRoundMatchGameRepository(prisma),
      findings,
      logger,
    }),
    kickoffEntries: new RootAdminKickoffEntry({
      sportEvents: events,
      matches: new PrismaSportEventRoundMatchRepository(prisma),
      bracket,
      games: new PrismaSportEventRoundMatchGameRepository(prisma),
      findings,
      domainEvents,
      logger,
    }),
    sportLeagues: buildSportLeagueService(prisma, logger, providers),
    testBoxScores: createTestBoxScoreService(prisma, domainEvents, findings),
    testSeriesGames: new TestSeriesGameService({ now: systemClock, matches: new PrismaSportEventRoundMatchRepository(prisma), games: new PrismaSportEventRoundMatchGameRepository(prisma), domainEvents }),
  };
}

/** A test event's box scores (#2031): the feed's one box score writer, over the same repository. */
function createTestBoxScoreService(
  prisma: PrismaClient,
  domainEvents: Pick<DomainEvents, 'collect'>,
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseOfSource' | 'raiseUnmappedParticipants' | 'resolveMovedSubjectsOfSource' | 'resolveOfEventValuesOfSource'>,
): TestBoxScoreService {
  const stats = new PrismaGamePlayerStatRepository(prisma);
  return new TestBoxScoreService({ stats, writer: new GamePlayerStatWriter({ stats, domainEvents, findings }) });
}

/** The sport league admin's service: its settings, its sync switch and its rankings. */
export function buildSportLeagueService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger | undefined,
  /** The provider leagues a sport league's event sync may name (domain-model-concepts §1 *The sync owns events*, #1997). */
  providers: SportDataProviderLookup,
): SportLeagueService {
  return new SportLeagueService({ now: systemClock,
    sports: new PrismaSportRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    templates: new PrismaContestConfigTemplateRepository(prisma),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    providers,
    platformTierProfiles: new PrismaPlatformTierProfileRepository(prisma),
    platformPricingProfiles: new PrismaPlatformPricingProfileRepository(prisma),
    platformScoringProfiles: new PrismaPlatformScoringProfileRepository(prisma),
    platformRatingProfiles: new PrismaPlatformRatingProfileRepository(prisma),
    findings: new PrismaProviderSyncFindingRepository(prisma),
    remapRuns: new PrismaProviderRemapRepository(prisma),
    polls: new PrismaPollRankReader(prisma),
    logger,
  });
}

/**
 * The one place a sport event's status changes, with its contest side effects on ports (#247).
 * Settlement and the template contests a release joins are passed in rather than built here: the
 * contest modules build them from this one.
 */
export function createEventLifecycleService(
  prisma: PrismaClient,
  options: {
    /** What follows a status change or a moved start (#1946): the app's one map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach' | 'collectAll'>;
    logger?: FastifyBaseLogger;
    contestSettlement: FinishedSportEventSettlement;
    /** Where a finished slot's job queues a settle job per contest covering it (18.A). */
    jobs: EventSettlementDeps['jobs'];
    /** Where a draft field contest that can never open is raised (#2015). */
    findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent' | 'resolveLeagueValuesOfProvider'>;
    /** Where the go-live job queues itself again at the next contest's cutoff (#2927). */
    goLiveJobs: EventLifecycleContestDeps['goLiveJobs'];
    /** The clock its jobs read once at their start; the wall clock unless a caller names another (#3082). */
    now: Clock;
  },
): EventLifecycleService {
  return new EventLifecycleService(
    {
      contests: new PrismaContestRepository(prisma),
      configurations: new PrismaContestConfigurationRepository(prisma),
      matches: new PrismaSportEventRoundMatchRepository(prisma),
      findings: options.findings,
      goLiveJobs: options.goLiveJobs,
    },
    new PrismaSportEventRepository(prisma),
    options.domainEvents,
    { contestSettlement: options.contestSettlement, jobs: options.jobs, activeJobs: new PrismaBackgroundJobRepository(prisma), slots: new PrismaSlotStatusRepository(prisma) },
    options.now,
    options.logger,
  );
}
