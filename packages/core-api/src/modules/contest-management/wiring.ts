/**
 * The one construction of ContestManagementService. Contest creation lives on the contests
 * module's `createContest` route (#245) and the configuration reads and writes on this module's,
 * so both build the service here rather than each wiring its dependencies.
 */
import type { EventBracketSeatsReads } from '../events/event-bracket-seats-reader';
import type { EventSetSlotReads } from '../events/event-set-slot-reader';
import type { SeasonSlotEventsReads } from '../events/season-slot-events-reader';
import { systemClock } from '../../core/clock';
import type { ContestOpenedNotice } from '../notifications/contest-notices';
import type { DomainEvents } from '../domain-events';
import type { FastifyBaseLogger } from 'fastify';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { ContestOpeningReader } from './contest-opening';
import { createBatchedContestOpeningReader, createContestSportEventReader } from './contest-sport-event-reader';
import { NoticeOfferingsReader } from './notice-offerings-reader';
import { OfferingParticipantsReader } from './offering-participants-reader';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import { seasonPoolValues } from '../events/sport-event-tier-service';
import { createEventGamesReader } from '../events/wiring';
import { ContestManagementService, type ContestManagementServiceDeps } from './service';
import type {
  ContestTypeDefinitionReader,
  ScoringFamilyDefinitionReader,
  BracketSeatRepository,
  ClosedYearReader,
  ContestSetupRepository,
  ContestConfigurationRepository,
  ContestRepository,
  LeagueRepository,
  PlayerTierSetRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  SportLeagueParticipantRepository,
  SportLeagueSeasonRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import { SquadsYetToEnterReader } from './squads-yet-to-enter';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface ContestManagementPorts {
  readonly eventBracketSeats: EventBracketSeatsReads;
  readonly eventSetSlots: EventSetSlotReads;
  /** The Seasons' teams (#3075), which a whole-Season pool must hold exactly, and the slots' seats (#3453), for the teams a contest covers from a bye. */
  readonly bracketSeats: Pick<BracketSeatRepository, 'findSeasonTeamParticipantIds' | 'findSlotSeats'>;
  readonly clutchCardOfferings: ClutchCardOfferingReader;
  readonly contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>;
  readonly scoringFamilyDefinitions: ScoringFamilyDefinitionReader;
  readonly contestSetups: Pick<ContestSetupRepository, 'findActiveSetupsOfLeagues' | 'findDefaultSetupsListing' | 'findSetupById'>;
  readonly contestConfigurations: Pick<ContestConfigurationRepository, 'editSettings' | 'findForEditByContest'>;
  readonly contests: Pick<ContestRepository, 'create' | 'findRowById' | 'findRunningShapesByLeague' | 'findSportLeagueIdsByYear' | 'findSportLeagueIdsOfEveryYear' | 'findSquadsHoldingEntries' | 'findWithCoverageById' | 'findWithDrawById' | 'moveStatus' | 'replaceCoveredSlots'>;
  readonly leagues: Pick<LeagueRepository, 'findById'>;
  readonly squads: Pick<SquadRepository, 'findActiveNames'>;
  /** Which championship years a league has closed (#3971): the Plan page counts the others. */
  readonly closedYears: Pick<ClosedYearReader, 'findYearNumbers'>;
  readonly playerTierSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  /** How many teams a league's weekly poll ranks (#3975): a ranked pick'em's top N bound. */
  readonly leaguePollSizes: LeaguePollSizes;
  readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findBySportEvents' | 'findFieldTeams'>;
  /** The names behind Create contest's Covers count (#3453). */
  readonly participants: Pick<SportLeagueParticipantRepository, 'findNamesInOrder'>;
  readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'countBySportEvents' | 'countWeekGamesBySportEvents' | 'findGameLocks' | 'findGameTimes' | 'findMovedToSlots' | 'findNextSquaresLocks' | 'findPostponedOrMoved' | 'findRoundCompletedAt' | 'findScheduledGames' | 'findSchedulesByMatchIds' | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSeatedFieldRowIds' | 'findShapeAtPlace' | 'findShapesBySportEvents' | 'findShapesInSeasonSlots' | 'findSlotsStillToLock' | 'findSlotsWithMatchupsKnown' | 'findSquaresGameSlot' | 'findSquaresGameIdsInSlot' | 'findSquaresGames' | 'findParticipantsInSeasonSlots'>;
  readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsBySportEvent' | 'findProviderIdsHeldElsewhere'>;
  readonly sportEventRounds: Pick<SportEventRoundRepository, 'findBySportEvents'>;
  readonly sportEventSlotParticipantValuations: Pick<SportEventSlotParticipantValuationRepository, 'findSeasonPoolRows' | 'findSlotPrices'>;
  readonly sportEventSlotTiers: Pick<SportEventSlotTierRepository, 'findSlotId'>;
  readonly sportEvents: Pick<SportEventRepository, 'countParticipants' | 'findContestEvents' | 'findSlots'>;
  /** Season slots with the event on each (#3994). */
  readonly seasonSlotEvents: SeasonSlotEventsReads;
  readonly sportLeagueSeasons: Pick<SportLeagueSeasonRepository, 'findFirstSetUpWeekSlotIds' | 'findDefinitionIdsOfSlots'>;
}

export function createContestManagementService(
  ports: Pick<ContestManagementPorts, 'contestTypeDefinitions' | 'scoringFamilyDefinitions' | 'bracketSeats' | 'participants' | 'eventBracketSeats' | 'eventSetSlots' | 'clutchCardOfferings' | 'contestSetups' | 'contestConfigurations' | 'contests' | 'closedYears' | 'leagues' | 'squads' | 'playerTierSets' | 'leaguePollSizes' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents' | 'seasonSlotEvents'>,
  logger: FastifyBaseLogger,
  planEntitlements: PlanEntitlementsService,
  options: {
    /** What follows a contest's status change (#1949): the app's one handler map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
    /** Who is told a contest has opened (#845); without it, nobody is. */
    contestOpened?: ContestOpenedNotice;
    /** The cups a new contest is counted in (#841, #2036): the app's one cup service. */
    cups: ContestManagementServiceDeps['cups'];
    /** The app's one tier service (#3004). */
    tiers: ContestManagementServiceDeps['tiers'];
    /** Create contest's event lists per sport league (#3960), built in the composition root with the public reads' lifetime. */
    eventLists: ContestManagementServiceDeps['eventLists'];
  },
): ContestManagementService {
  const eventGames = createEventGamesReader(ports);
  return new ContestManagementService({
    now: systemClock,
    offeringParticipants: new OfferingParticipantsReader({ games: eventGames, seats: ports.bracketSeats, participants: ports.participants, field: ports.sportEventParticipants }),
    contests: ports.contests,
    leagues: ports.leagues,
    squadsYetToEnter: new SquadsYetToEnterReader({ contests: ports.contests, squads: ports.squads }),
    contestSetups: ports.contestSetups,
    contestTypeDefinitions: ports.contestTypeDefinitions,
    scoringFamilyDefinitions: ports.scoringFamilyDefinitions,
    configurations: ports.contestConfigurations,
    tiers: options.tiers,
    logger,
    seasons: ports.seasonSlotEvents,
    eventLists: options.eventLists,
    sportEventReader: createContestSportEventReader({
      sportEvents: ports.sportEvents,
      field: ports.sportEventParticipants,
      tiers: ports.sportEventSlotTiers,
      setSlots: ports.eventSetSlots,
      valuations: ports.sportEventSlotParticipantValuations,
      playerSets: ports.playerTierSets,
      rounds: ports.sportEventRounds,
      seats: ports.eventBracketSeats,
      eventGames,
    }),
    cups: options.cups,
    planEntitlements,
    closedYears: ports.closedYears,
    clutchCardOffering: ports.clutchCardOfferings,
    pollSizes: ports.leaguePollSizes,
    contestOpened: options.contestOpened,
    domainEvents: options.domainEvents,
  });
}

/**
 * What asking whether a setup could open on an event needs (#1007): contest creation's reader,
 * plus the next game a squares contest could still be played on. Its reads are batched (#1316):
 * the events asked about together, as an event page's offers are, are read together, each read
 * once for all of them. Build one for each page read and let it go with it.
 */
export function createContestOpeningReader(ports: Pick<ContestManagementPorts, 'eventBracketSeats' | 'eventSetSlots' | 'playerTierSets' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents'>): ContestOpeningReader {
  return createBatchedContestOpeningReader({
    sportEvents: ports.sportEvents,
    field: ports.sportEventParticipants,
    tiers: ports.sportEventSlotTiers,
    setSlots: ports.eventSetSlots,
    valuations: ports.sportEventSlotParticipantValuations,
    playerSets: ports.playerTierSets,
    rounds: ports.sportEventRounds,
    seats: ports.eventBracketSeats,
    eventGames: createEventGamesReader(ports),
  });
}

/**
 * The commissioner notices' read of the default setups' offerings (#3955): built by the steps
 * Create contest's offerings are, loading only what the notices are about.
 */
export function createNoticeOfferingsReader(ports: Pick<ContestManagementPorts, 'eventBracketSeats' | 'eventSetSlots' | 'clutchCardOfferings' | 'contestSetups' | 'playerTierSets' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents' | 'seasonSlotEvents' | 'sportLeagueSeasons' | 'bracketSeats'>): NoticeOfferingsReader {
  return new NoticeOfferingsReader({
    templates: ports.contestSetups,
    seasons: ports.seasonSlotEvents,
    slots: ports.sportLeagueSeasons,
    sportEvents: createContestSportEventReader({
      sportEvents: ports.sportEvents,
      field: ports.sportEventParticipants,
      tiers: ports.sportEventSlotTiers,
      setSlots: ports.eventSetSlots,
      valuations: ports.sportEventSlotParticipantValuations,
      playerSets: ports.playerTierSets,
      rounds: ports.sportEventRounds,
      seats: ports.eventBracketSeats,
      eventGames: createEventGamesReader(ports),
    }),
    eventGames: createEventGamesReader(ports),
    clutchCardOffering: ports.clutchCardOfferings,
    seasonPools: { seasonPoolValues: (requests) => seasonPoolValues({ setSlots: ports.eventSetSlots, valuations: ports.sportEventSlotParticipantValuations, seasonTeams: ports.bracketSeats }, requests) },
  });
}
