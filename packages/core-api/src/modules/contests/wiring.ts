/**
 * The constructions of the contest services (#247), so each route module and the lifecycle
 * wiring build them one way, from ports.
 */
import type { EventBracketSeatsReads } from '../events/event-bracket-seats-reader';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';
import { systemClock } from '../../core/clock';
import { ReadCache } from '../../core/read-cache';
import { FinalBoxScoreWait, type FinalBoxScoreWaitDeps } from '../ingestion/stats/final-box-score-wait';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailService } from '../email';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { SportEventTierService } from '../events/sport-event-tier-service';
import type { EventSetSlotReads } from '../events/event-set-slot-reader';
import { createEventFieldReader, createEventGamesReader, createGameResultsReader } from '../events/wiring';
import type { EventGamesReader } from '../events/event-games-reader';
import type { GameResultsReader } from '../events/game-results-reader';
import type { LeaderboardFieldReads } from '../events/event-field-reader';
import { ContestSettlementService, type ContestSettlementDeps } from './contest-settlement-service';
import type { BracketStandingsReadDeps } from './bracket-standings';
import { ContestEntryStandingService } from './entry-standing';
import { ContestService, type ComputedLeaderboard, type ContestServiceDeps } from './service';
import { readContestStatusCacheTtlMs } from './contest-status-check';
import { InMemoryLeaderboardStore, readLeaderboardCacheMaxBoards, readLeaderboardCacheMaxStaleMs } from './leaderboard-cache';
import { SettledBoardParts } from './settled-board-parts';
import type { DomainEvents } from '../domain-events';
import type {
  ContestConfigurationRepository,
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestExpansionRepository,
  FieldGameRepository,
  ContestRepository,
  ContestSquaresRepository,
  GamePlayerStatRepository,
  ProviderSettingsRepository,
  SportLeagueRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SportLeagueParticipantRepository,
  WeekPollReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SlotResultsBatchRepository,
  SportEventRoundMatchRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
  ContestTypeDefinitionReader,
} from '@poolmaster/shared/db';
import type { CompositeTotalsReads } from '../player-scores/composite-totals-reader';
import type { EntryWithSquadReads } from '../contest-entries';
import type { GamePickReads } from '../contest-entry-picks/game-picks';
import type { RosterPickReads } from '../contest-entry-picks/roster-picks';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface ContestPorts {
  /** What each contest type is (#4419). */
  readonly contestTypeDefinitions: ContestTypeDefinitionReader;
  readonly eventSetSlots: EventSetSlotReads;
  readonly eventBracketSeats: EventBracketSeatsReads;
  /** Whether a contest's championship year takes no change any more (#4017): asked by its Re-settle. */
  readonly championshipYears: ChampionshipYearFrozenRead;
  readonly contestConfigurations: Pick<ContestConfigurationRepository, 'findBracketScoringByContest' | 'findBracketScoringByContests' | 'findEntryLimitByContest' | 'findEntryLimitsByContests' | 'findRosterScoringByContest' | 'findRosterScoringByContests' | 'findRulesByContest' | 'findRulesByContests' | 'findScoringSetupByContest' | 'findScoringSetupByContests' | 'findTiebreakerByContest' | 'findTiebreakersByContests'>;
  readonly contestEntries: Pick<ContestEntryRepository, 'countAllOfContest' | 'countByContests' | 'create' | 'delete' | 'edit' | 'holdsABox' | 'isEntryOfSquad' | 'findBySquadAndContests' | 'findIdsByContestAndSquad' | 'findNamesByContest' | 'findSubmitted' | 'findSubmittedOfSlot' | 'lockLeagueAndEnteredTeams'>;
  readonly entriesWithSquads: EntryWithSquadReads;
  readonly rosterPicks: RosterPickReads;
  readonly contestEntryRoundMatchPredictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent' | 'findByEntryAndEvent' | 'saveSettled'>;
  readonly gamePicks: GamePickReads;
  readonly contestEntrySlotStandings: ContestEntrySlotStandingRepository;
  readonly contestEntryStandings: Pick<ContestEntryStandingRepository, 'findByContest' | 'findOfEntry' | 'findSettledChampionOfEntry' | 'findSettledChampions' | 'findSettledSurvivorSeasonOfEntry' | 'findSettledSurvivorStandings' | 'upsertMany'>;
  readonly contestExpansions: Pick<ContestExpansionRepository, 'findHighestBands'>;
  readonly fieldGames: Pick<FieldGameRepository, 'findFieldRounds'>;
  readonly contests: Pick<ContestRepository, 'delete' | 'hasAnyInLeague' | 'findCurrentByLeague' | 'findCurrentEnteredBySquad' | 'findIdsCoveringSeasonSlot' | 'findLeaderboardInputVersions' | 'findOpenWindowsByLeague' | 'findRowById' | 'findSquaresOnGames' | 'findStatusSourceById' | 'findWithCoverageById' | 'findWithDrawById' | 'findWithDrawByIds' | 'findWithSportById' | 'moveStatus'>;
  readonly compositeTotals: CompositeTotalsReads;
  readonly gamePlayerStats: Pick<GamePlayerStatRepository, 'findFinalBoxScoreAwaitedGames'>;
  readonly providerSettings: Pick<ProviderSettingsRepository, 'findBoxScoreWaits'>;
  readonly sportLeagues: Pick<SportLeagueRepository, 'findMappingsSyncing'>;
  readonly leagueMemberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
  readonly leagues: Pick<LeagueRepository, 'findById'>;
  readonly participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  /** The events owner's stored week polls (#3975), as a ranked pick'em reads them. */
  readonly weekPolls: Pick<WeekPollReader, 'findForEvents'>;
  readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findBracketTeams' | 'findByIds' | 'findFieldsForEvents' | 'findHighestStartedRound' | 'findPickedRows' | 'findPlayerFieldForEvent' | 'findRoundProgress' | 'findScoringFields' | 'findScoringPlayers' | 'isSeated'>;
  readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'countBySportEvents' | 'countWeekGamesBySportEvents' | 'findGameInEvent' | 'findMatchResults' | 'findGameLocks' | 'findGameTimes' | 'findMovedToSlots' | 'findNextSquaresLocks' | 'findPostponedOrMoved' | 'findResultsByGameIds' | 'findResultsInSeasonSlot' | 'findRoundCompletedAt' | 'findScheduledGames' | 'findSchedulesByMatchIds' | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSeatedFieldRowIds' | 'findShapeAtPlace' | 'findShapesBySportEvents' | 'findShapesInSeasonSlots' | 'findSlotsStillToLock' | 'findSlotsWithMatchupsKnown' | 'findSquaresGameSlot' | 'findSquaresGames' | 'findParticipantsInSeasonSlots' | 'roundHoldsPeriodScore'>;
  /** Several slots' results in one statement, held only to build the game results reader (#4052). */
  readonly slotResultsBatch: SlotResultsBatchRepository;
  /** The Games' provider ids, held only to build the event games reader. */
  readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsBySportEvent' | 'findProviderIdsHeldElsewhere'>;
  readonly sportEvents: Pick<SportEventRepository, 'countParticipants' | 'findAllWithMatchFormats' | 'findContestEvents' | 'findNoticeEvents' | 'findRowsByIds' | 'findWithMatchFormats'>;
  readonly squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUser'>;
  readonly squads: Pick<SquadRepository, 'findById' | 'countActiveByLeague'>;
  readonly squares: Pick<ContestSquaresRepository, 'findDraw' | 'findSquares' | 'replaceWinners'>;
  readonly users: Pick<UserRepository, 'findByIds'>;
}

/** The bracket, pick'em (with a ranked pick'em's polls, #2165) and survivor reads, all through the events owner's two games readers (#4052). */
function createContestLeaderboardReadDeps(
  ports: Pick<ContestPorts, 'eventSetSlots' | 'eventBracketSeats' | 'contestConfigurations' | 'rosterPicks' | 'contestEntryRoundMatchPredictions' | 'gamePicks' | 'fieldGames' | 'compositeTotals' | 'weekPolls' | 'slotResultsBatch' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents'>,
): BracketStandingsReadDeps & {
  eventField: LeaderboardFieldReads;
  eventGames: EventGamesReader;
  gameResults: GameResultsReader;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent' | 'findByEntryAndEvent' | 'saveSettled'>;
  gamePicks: GamePickReads;
  picks: RosterPickReads;
  polls: Pick<WeekPollReader, 'findForEvents'>;
} {
  return {
    eventField: createEventFieldReader(ports),
    compositeTotals: ports.compositeTotals,
    fieldGames: ports.fieldGames,
    configurations: ports.contestConfigurations,
    picks: ports.rosterPicks,
    predictions: ports.contestEntryRoundMatchPredictions,
    gamePicks: ports.gamePicks,
    eventGames: createEventGamesReader(ports),
    gameResults: createGameResultsReader(ports),
    seats: ports.eventBracketSeats,
    polls: ports.weekPolls,
  };
}

/** The leaderboard cache's two settings (#3114), read once at start-up. */
const leaderboardCacheMaxStaleMs = readLeaderboardCacheMaxStaleMs(process.env);
const leaderboardCacheMaxBoards = readLeaderboardCacheMaxBoards(process.env);
/** How long a contest's status check is kept (#4095), read once at start-up. */
const contestStatusCacheTtlMs = readContestStatusCacheTtlMs(process.env);

export function createContestService(
  ports: Pick<ContestPorts, 'eventSetSlots' | 'eventBracketSeats' | 'contestTypeDefinitions' | 'contestConfigurations' | 'contestEntries' | 'entriesWithSquads' | 'rosterPicks' | 'contestEntryRoundMatchPredictions' | 'gamePicks' | 'contestEntrySlotStandings' | 'contestEntryStandings' | 'contestExpansions' | 'contests' | 'fieldGames' | 'compositeTotals' | 'leagueMemberships' | 'leagues' | 'participants' | 'weekPolls' | 'slotResultsBatch' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'squadMemberships' | 'squads' | 'users'>,
  logger: FastifyBaseLogger,
  options: {
    planEntitlements: PlanEntitlementsService;
    /** The app's one tier service (#3004). */
    tiers: ContestServiceDeps['tiers'];
    email?: EmailService;
    appBaseUrl?: string;
    /** How late a kept board may be sent while its successor computes; the environment's setting when left out. */
    leaderboardCacheMaxStaleMs?: number;
  },
): ContestService {
  return new ContestService({
    now: systemClock,
    contestTypeDefinitions: ports.contestTypeDefinitions,
    ...createContestLeaderboardReadDeps(ports),
    entries: ports.contestEntries,
    entriesWithSquads: ports.entriesWithSquads,
    contests: ports.contests,
    standings: ports.contestEntryStandings,
    slotStandings: ports.contestEntrySlotStandings,
    memberships: ports.leagueMemberships,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    leagues: ports.leagues,
    users: ports.users,
    sportEvents: ports.sportEvents,
    fieldRows: ports.sportEventParticipants,
    participants: ports.participants,
    tiers: options.tiers,
    planEntitlements: options.planEntitlements,
    expansions: ports.contestExpansions,
    logger,
    email: options.email,
    appBaseUrl: options.appBaseUrl,
    // The task's one store of boards (#3114): built here, once, with the one contest service.
    leaderboardStore: new InMemoryLeaderboardStore<ComputedLeaderboard>(leaderboardCacheMaxBoards),
    settledBoardParts: new SettledBoardParts(leaderboardCacheMaxBoards),
    leaderboardCacheMaxStaleMs: options.leaderboardCacheMaxStaleMs ?? leaderboardCacheMaxStaleMs,
    contestStatusCache: new ReadCache(contestStatusCacheTtlMs),
  });
}

/** One entry's row opened on its contest's leaderboard (#4096), off the boards the one contest service keeps. */
export function createContestEntryStandingService(
  ports: Pick<ContestPorts, 'eventSetSlots' | 'eventBracketSeats' | 'contestConfigurations' | 'entriesWithSquads' | 'rosterPicks' | 'contestEntryRoundMatchPredictions' | 'gamePicks' | 'contestEntrySlotStandings' | 'contestEntryStandings' | 'contests' | 'fieldGames' | 'compositeTotals' | 'participants' | 'weekPolls' | 'slotResultsBatch' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'squadMemberships'>,
  logger: FastifyBaseLogger,
  options: { boards: Pick<ContestService, 'keptBoardOf'>; tiers: Pick<SportEventTierService, 'pickValuesOfRows'> },
): ContestEntryStandingService {
  return new ContestEntryStandingService({
    now: systemClock,
    ...createContestLeaderboardReadDeps(ports),
    eventField: createEventFieldReader(ports),
    boards: options.boards,
    contests: ports.contests,
    entriesWithSquads: ports.entriesWithSquads,
    squadMemberships: ports.squadMemberships,
    standings: ports.contestEntryStandings,
    slotStandings: ports.contestEntrySlotStandings,
    sportEvents: ports.sportEvents,
    fieldRows: ports.sportEventParticipants,
    participants: ports.participants,
    tiers: options.tiers,
    logger,
  });
}

export function createContestSettlementService(
  ports: Pick<ContestPorts, 'eventSetSlots' | 'eventBracketSeats' | 'championshipYears' | 'contestConfigurations' | 'contestEntries' | 'rosterPicks' | 'contestEntryRoundMatchPredictions' | 'gamePicks' | 'contestEntrySlotStandings' | 'contestEntryStandings' | 'contests' | 'fieldGames' | 'compositeTotals' | 'gamePlayerStats' | 'weekPolls' | 'slotResultsBatch' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'squares' | 'providerSettings' | 'sportLeagues'>,
  logger: FastifyBaseLogger | undefined,
  options: {
    /** What follows settlement's writes (#1949, #1973): the app's one handler map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
    /** The box score reads a contest picking players asks for while it waits on them (#2670). */
    jobs: FinalBoxScoreWaitDeps['jobs'];
    /** Where a final box score overdue is raised (#2670). */
    findings: FinalBoxScoreWaitDeps['findings'];
    /** How soon it looks again while it waits. */
    boxScoreWait: FinalBoxScoreWaitDeps['tuning'];
    /** The app's one championship service (#3004): settlement records each squad's finish through it. */
    championship: ContestSettlementDeps['championship'];
  },
): ContestSettlementService {
  return new ContestSettlementService({
    now: systemClock,
    ...createContestLeaderboardReadDeps(ports),
    entries: ports.contestEntries,
    sportEvents: ports.sportEvents,
    contests: ports.contests,
    standings: ports.contestEntryStandings,
    slotStandings: ports.contestEntrySlotStandings,
    squares: ports.squares,
    years: ports.championshipYears,
    championship: options.championship,
    domainEvents: options.domainEvents,
    finalBoxScores: new FinalBoxScoreWait({ now: systemClock, stats: ports.gamePlayerStats, sportLeagues: ports.sportLeagues, providers: ports.providerSettings, jobs: options.jobs, findings: options.findings, tuning: options.boxScoreWait }),
    logger,
  });
}
