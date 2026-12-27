/**
 * The one construction of ContestManagementService. Contest creation lives on the contests
 * module's `createContest` route (#245) and the configuration reads and writes on this module's,
 * so both build the service here rather than each wiring its dependencies.
 */
import { systemClock } from '../../core/clock';
import type { ContestOpenedNotice } from '../notifications/contest-notices';
import type { DomainEvents } from '../domain-events';
import type { FastifyBaseLogger } from 'fastify';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { ContestOpeningReader } from './contest-opening';
import { createBatchedContestOpeningReader, createContestSportEventReader } from './contest-sport-event-reader';
import { NoticeOfferingsReader } from './notice-offerings-reader';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import { seasonPoolValues } from '../events/sport-event-tier-service';
import { createEventGamesReader } from '../events/wiring';
import { ContestManagementService, type ContestManagementServiceDeps } from './service';
import type {
  BracketSeatRepository,
  ClutchCardOfferingReader,
  ContestConfigTemplateRepository,
  ContestConfigurationRepository,
  ContestRepository,
  LeagueChampionshipYearRepository,
  LeagueRepository,
  PlayerTierSetRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  SportLeagueSeasonRepository,
  SportLeagueRepository,
  SportRepository,
} from '@poolmaster/shared/db';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface ContestManagementPorts {
  readonly bracketSeats: BracketSeatRepository;
  readonly clutchCardOfferings: ClutchCardOfferingReader;
  readonly contestConfigTemplates: ContestConfigTemplateRepository;
  readonly contestConfigurations: ContestConfigurationRepository;
  readonly contests: ContestRepository;
  readonly leagueChampionshipYears: LeagueChampionshipYearRepository;
  readonly leagues: LeagueRepository;
  readonly playerTierSets: PlayerTierSetRepository;
  /** How many teams a league's weekly poll ranks (#3975): a ranked pick'em's top N bound. */
  readonly leaguePollSizes: LeaguePollSizes;
  readonly sportEventParticipants: SportEventParticipantRepository;
  readonly sportEventRoundMatches: SportEventRoundMatchRepository;
  readonly sportEventRoundMatchGames: SportEventRoundMatchGameRepository;
  readonly sportEventRounds: SportEventRoundRepository;
  readonly sportEventSlotParticipantValuations: SportEventSlotParticipantValuationRepository;
  readonly sportEventSlotTiers: SportEventSlotTierRepository;
  readonly sportEvents: SportEventRepository;
  readonly sportLeagueSeasons: SportLeagueSeasonRepository;
  readonly sportLeagues: SportLeagueRepository;
  readonly sports: SportRepository;
}

export function createContestManagementService(
  ports: Pick<ContestManagementPorts, 'bracketSeats' | 'clutchCardOfferings' | 'contestConfigTemplates' | 'contestConfigurations' | 'contests' | 'leagueChampionshipYears' | 'leagues' | 'playerTierSets' | 'leaguePollSizes' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents' | 'sportLeagueSeasons' | 'sportLeagues' | 'sports'>,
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
  },
): ContestManagementService {
  return new ContestManagementService({
    now: systemClock,
    contests: ports.contests,
    leagues: ports.leagues,
    configTemplates: ports.contestConfigTemplates,
    configurations: ports.contestConfigurations,
    tiers: options.tiers,
    logger,
    seasons: ports.sportLeagueSeasons,
    sportCatalog: { sports: ports.sports, sportLeagues: ports.sportLeagues },
    sportEventReader: createContestSportEventReader({
      sportEvents: ports.sportEvents,
      field: ports.sportEventParticipants,
      tiers: ports.sportEventSlotTiers,
      valuations: ports.sportEventSlotParticipantValuations,
      playerSets: ports.playerTierSets,
      matches: ports.sportEventRoundMatches,
      rounds: ports.sportEventRounds,
      seats: ports.bracketSeats,
      eventGames: createEventGamesReader(ports),
    }),
    cups: options.cups,
    planEntitlements,
    championshipYears: ports.leagueChampionshipYears,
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
export function createContestOpeningReader(ports: Pick<ContestManagementPorts, 'bracketSeats' | 'playerTierSets' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents'>): ContestOpeningReader {
  return createBatchedContestOpeningReader({
    sportEvents: ports.sportEvents,
    field: ports.sportEventParticipants,
    tiers: ports.sportEventSlotTiers,
    valuations: ports.sportEventSlotParticipantValuations,
    playerSets: ports.playerTierSets,
    matches: ports.sportEventRoundMatches,
    rounds: ports.sportEventRounds,
    seats: ports.bracketSeats,
    eventGames: createEventGamesReader(ports),
  });
}

/**
 * The commissioner notices' read of the default setups' offerings (#3955): built by the steps
 * Create contest's offerings are, loading only what the notices are about.
 */
export function createNoticeOfferingsReader(ports: Pick<ContestManagementPorts, 'bracketSeats' | 'clutchCardOfferings' | 'contestConfigTemplates' | 'playerTierSets' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEventSlotParticipantValuations' | 'sportEventSlotTiers' | 'sportEvents' | 'sportLeagueSeasons'>): NoticeOfferingsReader {
  return new NoticeOfferingsReader({
    templates: ports.contestConfigTemplates,
    seasons: ports.sportLeagueSeasons,
    sportEvents: createContestSportEventReader({
      sportEvents: ports.sportEvents,
      field: ports.sportEventParticipants,
      tiers: ports.sportEventSlotTiers,
      valuations: ports.sportEventSlotParticipantValuations,
      playerSets: ports.playerTierSets,
      matches: ports.sportEventRoundMatches,
      rounds: ports.sportEventRounds,
      seats: ports.bracketSeats,
      eventGames: createEventGamesReader(ports),
    }),
    eventGames: createEventGamesReader(ports),
    clutchCardOffering: ports.clutchCardOfferings,
    seasonPools: { seasonPoolValues: (requests) => seasonPoolValues({ tiers: ports.sportEventSlotTiers, valuations: ports.sportEventSlotParticipantValuations }, requests) },
  });
}
