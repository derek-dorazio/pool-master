/**
 * The constructions of the contest services (#247), so each route module and the lifecycle
 * wiring build them one way, from ports.
 */
import { systemClock } from '../../core/clock';
import { FinalBoxScoreWait, type FinalBoxScoreWaitDeps } from '../ingestion/stats/final-box-score-wait';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailService } from '../email';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { createEventFieldReader } from '../events/wiring';
import { EventResults } from '../events/event-derivations';
import type { EventFieldCache } from '../events/event-field-cache';
import type { EventFieldReads } from '../events/event-field-reader';
import { ContestSettlementService, type ContestSettlementDeps } from './contest-settlement-service';
import type { BracketStandingsReadDeps } from './bracket-standings';
import { ContestService, type ContestServiceDeps, type StoredLeaderboard } from './service';
import { readLeaderboardSnapshotMaxAgeMs } from './leaderboard-snapshots';
import { JobLeaderboardRebuilds } from './leaderboard-rebuild-job-requests';
import type { DomainEvents } from '../domain-events';
import type {
  BackgroundJobRepository,
  ScopeLocks,
  BracketSeatRepository,
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestExpansionRepository,
  ContestLeaderboardSnapshotRepository,
  FieldGameRepository,
  ContestRepository,
  ContestSquaresRepository,
  GamePlayerScoreRepository,
  GamePlayerStatRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  ParticipantRepository,
  PollRankReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchRepository,
  SportLeagueRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface ContestPorts {
  readonly backgroundJobs: BackgroundJobRepository;
  readonly scopeLocks: ScopeLocks;
  readonly bracketSeats: BracketSeatRepository;
  readonly contestConfigurations: ContestConfigurationRepository;
  readonly contestEntries: ContestEntryRepository;
  readonly contestEntryPicks: ContestEntryPickRepository;
  readonly contestEntryRoundMatchPredictions: ContestEntryRoundMatchPredictionRepository;
  readonly contestEntrySlotStandings: ContestEntrySlotStandingRepository;
  readonly contestEntryStandings: ContestEntryStandingRepository;
  readonly contestExpansions: ContestExpansionRepository;
  readonly contestLeaderboardSnapshots: ContestLeaderboardSnapshotRepository<StoredLeaderboard>;
  readonly fieldGames: FieldGameRepository;
  readonly contests: ContestRepository;
  readonly gamePlayerScores: GamePlayerScoreRepository;
  readonly gamePlayerStats: GamePlayerStatRepository;
  readonly leagueMemberships: LeagueMembershipRepository;
  readonly leagues: LeagueRepository;
  readonly participants: ParticipantRepository;
  readonly pollRanks: PollRankReader;
  readonly sportEventParticipants: SportEventParticipantRepository;
  readonly sportEventRoundMatches: SportEventRoundMatchRepository;
  readonly sportEvents: SportEventRepository;
  readonly sportLeagues: SportLeagueRepository;
  readonly squadMemberships: SquadMembershipRepository;
  readonly squads: SquadRepository;
  readonly squares: ContestSquaresRepository;
  readonly users: UserRepository;
}

/** The bracket, pick'em (with a ranked pick'em's polls, #2165) and survivor reads, plus the batched match read the season leaderboards take (#762). */
function createContestLeaderboardReadDeps(
  ports: Pick<ContestPorts, 'bracketSeats' | 'contestConfigurations' | 'contestEntries' | 'contestEntryPicks' | 'contestEntryRoundMatchPredictions' | 'fieldGames' | 'gamePlayerScores' | 'pollRanks' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEvents'>,
  fieldCache: EventFieldCache,
): BracketStandingsReadDeps & {
  eventParticipants: EventFieldReads;
  matches: SportEventRoundMatchRepository;
  predictions: ContestEntryRoundMatchPredictionRepository;
  polls: PollRankReader;
} {
  return {
    eventParticipants: createEventFieldReader(ports, fieldCache),
    compositeTotals: ports.gamePlayerScores,
    fieldGames: ports.fieldGames,
    configurations: ports.contestConfigurations,
    entries: ports.contestEntries,
    picks: ports.contestEntryPicks,
    predictions: ports.contestEntryRoundMatchPredictions,
    matches: ports.sportEventRoundMatches,
    seats: ports.bracketSeats,
    polls: ports.pollRanks,
  };
}

/** How old a stored leaderboard may be before a read computes it again (#1435). */
const leaderboardSnapshotMaxAgeMs = readLeaderboardSnapshotMaxAgeMs(process.env);

export function createContestService(
  ports: Pick<ContestPorts, 'bracketSeats' | 'contestConfigurations' | 'contestEntries' | 'contestEntryPicks' | 'contestEntryRoundMatchPredictions' | 'contestEntrySlotStandings' | 'contestEntryStandings' | 'contestExpansions' | 'contestLeaderboardSnapshots' | 'contests' | 'fieldGames' | 'gamePlayerScores' | 'leagueMemberships' | 'leagues' | 'participants' | 'pollRanks' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEvents' | 'sportLeagues' | 'squadMemberships' | 'squads' | 'users'>,
  logger: FastifyBaseLogger,
  options: {
    planEntitlements: PlanEntitlementsService;
    /** The app's one tier service (#3004). */
    tiers: ContestServiceDeps['tiers'];
    /** The app's one event field cache, built in index.ts (#1163). */
    fieldCache: EventFieldCache;
    /**
     * The app's one job queue, built at the composition root (#3152). A stale stored board is
     * rebuilt by a job; the queue stays here until #3114 turns that rebuild into a follow-up.
     */
    leaderboardRebuildJobs: ConstructorParameters<typeof JobLeaderboardRebuilds>[0];
    email?: EmailService;
    appBaseUrl?: string;
  },
): ContestService {
  return new ContestService({
    now: systemClock,
    ...createContestLeaderboardReadDeps(ports, options.fieldCache),
    contests: ports.contests,
    standings: ports.contestEntryStandings,
    slotStandings: ports.contestEntrySlotStandings,
    memberships: ports.leagueMemberships,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    leagues: ports.leagues,
    users: ports.users,
    sportEvents: ports.sportEvents,
    sportLeagues: ports.sportLeagues,
    fieldRows: ports.sportEventParticipants,
    participants: ports.participants,
    tiers: options.tiers,
    planEntitlements: options.planEntitlements,
    expansions: ports.contestExpansions,
    logger,
    email: options.email,
    appBaseUrl: options.appBaseUrl,
    leaderboardSnapshots: ports.contestLeaderboardSnapshots,
    leaderboardSnapshotMaxAgeMs,
    // Stale stored boards that my entries or a cup's projection computed are rebuilt by a job
    // (#1788), which the runner on any task claims on its next poll.
    leaderboardRebuilds: new JobLeaderboardRebuilds(options.leaderboardRebuildJobs),
  });
}

export function createContestSettlementService(
  ports: Pick<ContestPorts, 'bracketSeats' | 'contestConfigurations' | 'contestEntries' | 'contestEntryPicks' | 'contestEntryRoundMatchPredictions' | 'contestEntrySlotStandings' | 'contestEntryStandings' | 'contests' | 'fieldGames' | 'gamePlayerScores' | 'gamePlayerStats' | 'pollRanks' | 'sportEventParticipants' | 'sportEventRoundMatches' | 'sportEvents' | 'squares' | 'scopeLocks'>,
  logger: FastifyBaseLogger | undefined,
  options: {
    /** What follows settlement's writes (#1949, #1973): the app's one handler map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach' | 'collectResults'>;
    /** The box score reads a contest picking players asks for while it waits on them (#2670). */
    jobs: FinalBoxScoreWaitDeps['jobs'];
    /** Where a final box score overdue is raised (#2670). */
    findings: FinalBoxScoreWaitDeps['findings'];
    /** The app's one championship service (#3004): settlement records each squad's finish through it. */
    championship: ContestSettlementDeps['championship'];
    /** The app's one event field cache, built in index.ts (#1163). */
    fieldCache: EventFieldCache;
  },
): ContestSettlementService {
  return new ContestSettlementService({
    now: systemClock,
    ...createContestLeaderboardReadDeps(ports, options.fieldCache),
    sportEvents: ports.sportEvents,
    contests: ports.contests,
    standings: ports.contestEntryStandings,
    slotStandings: ports.contestEntrySlotStandings,
    squares: ports.squares,
    championship: options.championship,
    domainEvents: options.domainEvents,
    // The one raiser of result changes (#3113): settlement moves its events' results versions.
    eventResults: new EventResults({ domainEvents: options.domainEvents, sportEvents: ports.sportEvents }),
    scopeLocks: ports.scopeLocks,
    finalBoxScores: new FinalBoxScoreWait({ now: systemClock, stats: ports.gamePlayerStats, jobs: options.jobs, findings: options.findings }),
    logger,
  });
}
