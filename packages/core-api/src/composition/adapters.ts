// The one place that builds a database adapter (rules/architecture-principles.md §4 *The target shape*).

import type { PrismaClient } from '@prisma/client';
import type {
  BackgroundJobRepository,
  BracketSeatRepository,
  ChampionshipProfileRepository,
  ChampionshipRepository,
  ChampionshipYearRepository,
  ClutchCardOfferingReader,
  ContestConfigTemplateRepository,
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryPickWriter,
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestExpansionRepository,
  ContestLeaderboardSnapshotRepository,
  ContestRepository,
  ContestResettleRepository,
  ContestSquaresRepository,
  CupRepository,
  CustomerReader,
  EmailChangeTransaction,
  EmailChangeUndoTokenRepository,
  EmailMessageRepository,
  EmailOptOutRepository,
  EmailSuppressionRepository,
  EventPageRepository,
  FieldGameRepository,
  GamePlayerScoreRepository,
  GamePlayerStatRepository,
  InvitationEmailTransaction,
  LeagueChampionshipYearRepository,
  LeagueCupSettingsTransaction,
  LeagueFavoriteSportLeagueRepository,
  LeagueFeatureSwitchRepository,
  LeagueInvitationRepository,
  LeagueJoinTransaction,
  LeagueMembershipRepository,
  LeaguePaymentRepository,
  LeagueRepository,
  LeagueSetupGuideRepository,
  MembershipTransaction,
  ParticipantProviderMappingRepository,
  PasswordResetTokenRepository,
  ParticipantRepository,
  PlatformPricingProfileRepository,
  PlatformRatingProfileRepository,
  PlatformRuntimeConfigRepository,
  PlatformScoringProfileRepository,
  PlatformTierProfileRepository,
  PlayerRatingRepository,
  PlayerTierSetRepository,
  PointsProfileRepository,
  PollRankReader,
  ProviderRemapRepository,
  ProviderDefinitionMappingRepository,
  ProviderDocumentRepository,
  ProviderSettingsRepository,
  ProviderSyncFindingRepository,
  ProviderSyncRunRepository,
  RefreshTokenRepository,
  SeasonCompetitionStatusRepository,
  AdminOverrideRepository,
  SlotNamePatternRepository,
  SlotStatusRepository,
  SlotTiebreakerRepository,
  ScopeLocks,
  SportEventContestReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  SportLeagueOverviewReader,
  SportLeaguePageReader,
  SportLeagueRepository,
  SportLeagueRosterRepository,
  SportLeagueSeasonRepository,
  SportRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
  StandingsEmailPositionRepository,
  SyncDueWorkReader,
  UpcomingStartsReader,
  UserCredentialsRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import { PrismaBackgroundJobRepository } from '../adapters/prisma-background-job-repository';
import { PrismaBracketSeatRepository } from '../adapters/prisma-bracket-seat-repository';
import { PrismaChampionshipRepository } from '../adapters/prisma-championship-repository';
import { PrismaChampionshipYearRepository } from '../adapters/prisma-championship-year-repository';
import { PrismaClutchCardOfferingReader } from '../adapters/prisma-clutch-card-offering-reader';
import { PrismaContestEntryPickRepository } from '../adapters/prisma-contest-entry-pick-repository';
import { PrismaContestEntryPickWriter } from '../adapters/prisma-contest-entry-pick-writer';
import { PrismaContestEntryRepository, PrismaStandingsEmailPositionRepository } from '../adapters/prisma-contest-entry-repository';
import { PrismaContestEntryRoundMatchPredictionRepository } from '../adapters/prisma-contest-entry-round-match-prediction-repository';
import { PrismaContestEntryStandingRepository, PrismaContestEntrySlotStandingRepository } from '../adapters/prisma-contest-entry-standing-repository';
import { PrismaContestExpansionRepository } from '../adapters/prisma-contest-expansion-repository';
import { PrismaContestLeaderboardSnapshotRepository } from '../adapters/prisma-contest-leaderboard-snapshot-repository';
import { PrismaContestConfigurationRepository, PrismaContestConfigTemplateRepository } from '../adapters/prisma-contest-management-repositories';
import { PrismaContestRepository } from '../adapters/prisma-contest-repository';
import { PrismaContestResettleRepository } from '../adapters/prisma-contest-resettle-repository';
import { PrismaCupRepository } from '../adapters/prisma-cup-repository';
import { PrismaCustomerReader } from '../adapters/prisma-customer-reader';
import { PrismaEmailChangeTransaction } from '../adapters/prisma-email-change-transaction';
import { PrismaEmailChangeUndoTokenRepository } from '../adapters/prisma-email-change-undo-token-repository';
import { PrismaPasswordResetTokenRepository } from '../adapters/prisma-password-reset-token-repository';
import { PrismaRefreshTokenRepository } from '../adapters/prisma-refresh-token-repository';
import { PrismaUserCredentialsRepository } from '../adapters/prisma-user-credentials-repository';
import { PrismaEmailMessageRepository } from '../adapters/prisma-email-message-repository';
import { PrismaEmailOptOutRepository } from '../adapters/prisma-email-opt-out-repository';
import { PrismaEmailSuppressionRepository } from '../adapters/prisma-email-suppression-repository';
import { PrismaEventPageRepository } from '../adapters/prisma-event-page-repository';
import { PrismaFieldGameRepository } from '../adapters/prisma-field-game-repositories';
import { PrismaGamePlayerScoreRepository } from '../adapters/prisma-game-player-score-repository';
import { PrismaGamePlayerStatRepository } from '../adapters/prisma-game-player-stat-repository';
import { PrismaInvitationEmailTransaction } from '../adapters/prisma-invitation-email-transaction';
import { PrismaLeagueChampionshipYearRepository } from '../adapters/prisma-league-championship-year-repository';
import { PrismaLeagueCupSettingsTransaction } from '../adapters/prisma-league-cup-settings-transaction';
import { PrismaLeagueFavoriteSportLeagueRepository } from '../adapters/prisma-league-favorite-sport-league-repository';
import { PrismaLeagueFeatureSwitchRepository } from '../adapters/prisma-league-feature-switch-repository';
import { PrismaLeagueInvitationRepository } from '../adapters/prisma-league-invitation-repository';
import { PrismaLeagueJoinTransaction } from '../adapters/prisma-league-join-transaction';
import { PrismaLeagueMembershipRepository } from '../adapters/prisma-league-membership-repository';
import { PrismaLeaguePaymentRepository } from '../adapters/prisma-league-payment-repository';
import { PrismaLeagueRepository } from '../adapters/prisma-league-repository';
import { PrismaLeagueSetupGuideRepository } from '../adapters/prisma-league-setup-guide-repository';
import { PrismaSportEventRoundMatchRepository, PrismaSportEventRoundMatchGameRepository } from '../adapters/prisma-match-repositories';
import { PrismaMembershipTransaction } from '../adapters/prisma-membership-transaction';
import { PrismaParticipantProviderMappingRepository } from '../adapters/prisma-participant-provider-mapping-repository';
import { PrismaParticipantRepository } from '../adapters/prisma-participant-repository';
import { PrismaPlatformRatingProfileRepository } from '../adapters/prisma-platform-rating-profile-repository';
import { PrismaPlatformRuntimeConfigRepository } from '../adapters/prisma-platform-runtime-config-repository';
import { PrismaPlatformScoringProfileRepository } from '../adapters/prisma-platform-scoring-profile-repository';
import { PrismaPlayerRatingRepository } from '../adapters/prisma-player-rating-repository';
import { PrismaPlayerTierSetRepository } from '../adapters/prisma-player-tier-set-repository';
import { PrismaChampionshipProfileRepository, PrismaPointsProfileRepository } from '../adapters/prisma-points-profile-repositories';
import { PrismaPollRankReader } from '../adapters/prisma-poll-rank-reader';
import { PrismaPlatformPricingProfileRepository, PrismaPlatformTierProfileRepository } from '../adapters/prisma-profile-repositories';
import { PrismaProviderRemapRepository } from '../adapters/prisma-provider-remap-repository';
import { PrismaProviderDocumentRepository } from '../adapters/prisma-provider-document-repository';
import { PrismaProviderDefinitionMappingRepository } from '../adapters/prisma-provider-definition-mapping-repository';
import { PrismaProviderSettingsRepository } from '../adapters/prisma-provider-settings-repository';
import { PrismaProviderSyncFindingRepository } from '../adapters/prisma-provider-sync-finding-repository';
import { PrismaProviderSyncRunRepository } from '../adapters/prisma-provider-sync-run-repository';
import { PrismaSeasonCompetitionStatusRepository } from '../adapters/prisma-season-competition-status-repository';
import { PrismaAdminOverrideRepository } from '../adapters/prisma-admin-override-repository';
import { PrismaSlotNamePatternRepository } from '../adapters/prisma-slot-name-pattern-repository';
import { PrismaSlotStatusRepository } from '../adapters/prisma-slot-status-repository';
import { PrismaSlotTiebreakerRepository } from '../adapters/prisma-slot-tiebreaker-repository';
import { PrismaScopeLocks } from '../adapters/prisma-scope-locks';
import { PrismaSportRepository, PrismaSportLeagueRepository, PrismaSportEventRepository, PrismaSportEventRoundRepository, PrismaSportEventParticipantRepository, PrismaSportEventSlotTierRepository, PrismaSportEventSlotParticipantValuationRepository } from '../adapters/prisma-sport-catalog-repositories';
import { PrismaSportEventContestReader } from '../adapters/prisma-sport-event-contest-reader';
import { PrismaSportLeagueOverviewReader } from '../adapters/prisma-sport-league-overview-reader';
import { PrismaSportLeaguePageReader } from '../adapters/prisma-sport-league-page-reader';
import { PrismaSportLeagueRosterRepository } from '../adapters/prisma-sport-league-roster-repository';
import { PrismaSportLeagueSeasonRepository } from '../adapters/prisma-sport-league-season-repository';
import { PrismaSquadMembershipRepository } from '../adapters/prisma-squad-membership-repository';
import { PrismaSquadOwnerInvitationRepository } from '../adapters/prisma-squad-owner-invitation-repository';
import { PrismaSquadRepository } from '../adapters/prisma-squad-repository';
import { PrismaSquaresRepository } from '../adapters/prisma-squares-repository';
import { PrismaSyncDueWorkReader } from '../adapters/prisma-sync-due-work-reader';
import { PrismaUpcomingStartsReader } from '../adapters/prisma-upcoming-starts-reader';
import { PrismaUserRepository } from '../adapters/prisma-user-repository';
import type { LeagueMembershipCache } from '../core/league-membership-cache';
import type { StoredLeaderboard } from '../modules/contests/service';
import { DueRowClaims } from '../adapters/due-row-claims';
import { RowLocks } from '../adapters/row-locks';
import type { RepositoryClient } from '../core/repository-client';

export interface BuildAdaptersDeps {
  /** The task's one league membership cache: every adapter that reads or changes a membership shares it. */
  readonly leagueMembershipCache: LeagueMembershipCache;
}

/**
 * Builds every repository, reader and transaction adapter once, over the one client.
 *
 * Each is declared as its port, so what the root hands out is the port and nothing an adapter
 * class adds to it. No logic belongs here: one construction per line.
 */
export function buildAdapters(fullClient: PrismaClient, { leagueMembershipCache }: BuildAdaptersDeps) {
  // Every adapter holds the client without raw statements; only the locks and the claims hold the full one (#3154).
  const prisma: RepositoryClient = fullClient;
  const locks = new RowLocks(fullClient);
  const claims = new DueRowClaims(fullClient);
  const users: UserRepository = new PrismaUserRepository(prisma, locks);
  const userCredentials: UserCredentialsRepository = new PrismaUserCredentialsRepository(prisma);
  const refreshTokens: RefreshTokenRepository = new PrismaRefreshTokenRepository(prisma);
  const passwordResetTokens: PasswordResetTokenRepository = new PrismaPasswordResetTokenRepository(prisma);
  const emailChangeUndoTokens: EmailChangeUndoTokenRepository = new PrismaEmailChangeUndoTokenRepository(prisma);
  const leagues: LeagueRepository = new PrismaLeagueRepository(prisma, locks);
  const leagueSetupGuides: LeagueSetupGuideRepository = new PrismaLeagueSetupGuideRepository(prisma);
  const leagueFavoriteSportLeagues: LeagueFavoriteSportLeagueRepository = new PrismaLeagueFavoriteSportLeagueRepository(prisma);
  const leagueFeatureSwitches: LeagueFeatureSwitchRepository = new PrismaLeagueFeatureSwitchRepository(prisma);
  const leagueMemberships: LeagueMembershipRepository = new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache, locks);
  const leagueInvitations: LeagueInvitationRepository = new PrismaLeagueInvitationRepository(prisma);
  const leaguePayments: LeaguePaymentRepository = new PrismaLeaguePaymentRepository(prisma);
  const leagueChampionshipYears: LeagueChampionshipYearRepository = new PrismaLeagueChampionshipYearRepository(prisma);
  const squads: SquadRepository = new PrismaSquadRepository(prisma, locks);
  const squadMemberships: SquadMembershipRepository = new PrismaSquadMembershipRepository(prisma, locks);
  const squadOwnerInvitations: SquadOwnerInvitationRepository = new PrismaSquadOwnerInvitationRepository(prisma);
  const invitationEmailTransaction: InvitationEmailTransaction = new PrismaInvitationEmailTransaction(prisma);
  const emailChangeTransaction: EmailChangeTransaction = new PrismaEmailChangeTransaction(prisma, locks);
  const membershipTransaction: MembershipTransaction = new PrismaMembershipTransaction(prisma, leagueMembershipCache, locks);
  const leagueJoinTransaction: LeagueJoinTransaction = new PrismaLeagueJoinTransaction(prisma, leagueMembershipCache, locks);
  const leagueCupSettingsTransaction: LeagueCupSettingsTransaction = new PrismaLeagueCupSettingsTransaction(prisma);
  const contests: ContestRepository = new PrismaContestRepository(prisma, locks);
  const contestConfigurations: ContestConfigurationRepository = new PrismaContestConfigurationRepository(prisma);
  const contestConfigTemplates: ContestConfigTemplateRepository = new PrismaContestConfigTemplateRepository(prisma);
  const contestEntries: ContestEntryRepository = new PrismaContestEntryRepository(prisma, locks);
  const contestEntryPicks: ContestEntryPickRepository = new PrismaContestEntryPickRepository(prisma);
  const contestEntryPickWriter: ContestEntryPickWriter = new PrismaContestEntryPickWriter(prisma, locks);
  const contestEntryRoundMatchPredictions: ContestEntryRoundMatchPredictionRepository = new PrismaContestEntryRoundMatchPredictionRepository(prisma);
  const contestEntryStandings: ContestEntryStandingRepository = new PrismaContestEntryStandingRepository(prisma);
  const contestEntrySlotStandings: ContestEntrySlotStandingRepository = new PrismaContestEntrySlotStandingRepository(prisma);
  const standingsEmailPositions: StandingsEmailPositionRepository = new PrismaStandingsEmailPositionRepository(prisma);
  const contestLeaderboardSnapshots: ContestLeaderboardSnapshotRepository<StoredLeaderboard> = new PrismaContestLeaderboardSnapshotRepository(prisma);
  const contestExpansions: ContestExpansionRepository = new PrismaContestExpansionRepository(prisma, locks);
  const contestResettles: ContestResettleRepository = new PrismaContestResettleRepository(prisma);
  const squares: ContestSquaresRepository = new PrismaSquaresRepository(prisma, locks);
  const cups: CupRepository = new PrismaCupRepository(prisma, locks);
  const championships: ChampionshipRepository = new PrismaChampionshipRepository(prisma);
  const championshipYears: ChampionshipYearRepository = new PrismaChampionshipYearRepository(prisma);
  const championshipProfiles: ChampionshipProfileRepository = new PrismaChampionshipProfileRepository(prisma);
  const pointsProfiles: PointsProfileRepository = new PrismaPointsProfileRepository(prisma);
  const platformPricingProfiles: PlatformPricingProfileRepository = new PrismaPlatformPricingProfileRepository(prisma);
  const platformTierProfiles: PlatformTierProfileRepository = new PrismaPlatformTierProfileRepository(prisma);
  const platformRatingProfiles: PlatformRatingProfileRepository = new PrismaPlatformRatingProfileRepository(prisma);
  const platformScoringProfiles: PlatformScoringProfileRepository = new PrismaPlatformScoringProfileRepository(prisma);
  const platformRuntimeConfig: PlatformRuntimeConfigRepository = new PrismaPlatformRuntimeConfigRepository(prisma, locks);
  const playerRatings: PlayerRatingRepository = new PrismaPlayerRatingRepository(prisma, locks);
  const playerTierSets: PlayerTierSetRepository = new PrismaPlayerTierSetRepository(prisma);
  const gamePlayerScores: GamePlayerScoreRepository = new PrismaGamePlayerScoreRepository(prisma);
  const gamePlayerStats: GamePlayerStatRepository = new PrismaGamePlayerStatRepository(prisma, locks);
  const participants: ParticipantRepository = new PrismaParticipantRepository(prisma, locks);
  const participantProviderMappings: ParticipantProviderMappingRepository = new PrismaParticipantProviderMappingRepository(prisma);
  const sports: SportRepository = new PrismaSportRepository(prisma);
  const sportLeagues: SportLeagueRepository = new PrismaSportLeagueRepository(prisma, locks);
  const sportLeagueSeasons: SportLeagueSeasonRepository = new PrismaSportLeagueSeasonRepository(prisma);
  const sportLeagueRosters: SportLeagueRosterRepository = new PrismaSportLeagueRosterRepository(prisma, locks);
  const sportLeagueOverviews: SportLeagueOverviewReader = new PrismaSportLeagueOverviewReader(prisma);
  const sportLeaguePages: SportLeaguePageReader = new PrismaSportLeaguePageReader(prisma);
  const sportEvents: SportEventRepository = new PrismaSportEventRepository(prisma);
  const sportEventRounds: SportEventRoundRepository = new PrismaSportEventRoundRepository(prisma);
  const sportEventRoundMatches: SportEventRoundMatchRepository = new PrismaSportEventRoundMatchRepository(prisma);
  const sportEventRoundMatchGames: SportEventRoundMatchGameRepository = new PrismaSportEventRoundMatchGameRepository(prisma);
  const sportEventParticipants: SportEventParticipantRepository = new PrismaSportEventParticipantRepository(prisma);
  const sportEventSlotTiers: SportEventSlotTierRepository = new PrismaSportEventSlotTierRepository(prisma);
  const sportEventSlotParticipantValuations: SportEventSlotParticipantValuationRepository = new PrismaSportEventSlotParticipantValuationRepository(prisma);
  const sportEventContests: SportEventContestReader = new PrismaSportEventContestReader(prisma);
  const fieldGames: FieldGameRepository = new PrismaFieldGameRepository(prisma);
  const bracketSeats: BracketSeatRepository = new PrismaBracketSeatRepository(prisma);
  const seasonCompetitionStatuses: SeasonCompetitionStatusRepository = new PrismaSeasonCompetitionStatusRepository(prisma);
  // The one way a scope's row is locked (#3555): the services' port, and the standing-override read's lock.
  const scopeLocks: ScopeLocks = new PrismaScopeLocks(locks);
  const adminOverrides: AdminOverrideRepository = new PrismaAdminOverrideRepository(prisma, scopeLocks);
  const slotStatuses: SlotStatusRepository = new PrismaSlotStatusRepository(prisma);
  const slotTiebreakers: SlotTiebreakerRepository = new PrismaSlotTiebreakerRepository(prisma);
  const slotNamePatterns: SlotNamePatternRepository = new PrismaSlotNamePatternRepository(prisma);
  const clutchCardOfferings: ClutchCardOfferingReader = new PrismaClutchCardOfferingReader(prisma, locks);
  const pollRanks: PollRankReader = new PrismaPollRankReader(prisma);
  const eventPages: EventPageRepository = new PrismaEventPageRepository(prisma);
  const emailMessages: EmailMessageRepository = new PrismaEmailMessageRepository(prisma, claims);
  const emailOptOuts: EmailOptOutRepository = new PrismaEmailOptOutRepository(prisma);
  const emailSuppressions: EmailSuppressionRepository = new PrismaEmailSuppressionRepository(prisma);
  const backgroundJobs: BackgroundJobRepository = new PrismaBackgroundJobRepository(prisma, claims);
  const providerSettings: ProviderSettingsRepository = new PrismaProviderSettingsRepository(prisma);
  const providerDocuments: ProviderDocumentRepository = new PrismaProviderDocumentRepository(prisma);
  const providerDefinitionMappings: ProviderDefinitionMappingRepository = new PrismaProviderDefinitionMappingRepository(prisma);
  const providerSyncRuns: ProviderSyncRunRepository = new PrismaProviderSyncRunRepository(prisma);
  const providerSyncFindings: ProviderSyncFindingRepository = new PrismaProviderSyncFindingRepository(prisma);
  const providerRemap: ProviderRemapRepository = new PrismaProviderRemapRepository(prisma);
  const syncDueWork: SyncDueWorkReader = new PrismaSyncDueWorkReader(prisma);
  const upcomingStarts: UpcomingStartsReader = new PrismaUpcomingStartsReader(prisma);
  const customers: CustomerReader = new PrismaCustomerReader(prisma);
  return {
    users,
    userCredentials,
    refreshTokens,
    passwordResetTokens,
    emailChangeUndoTokens,
    leagues,
    leagueSetupGuides,
    leagueFavoriteSportLeagues,
    leagueFeatureSwitches,
    leagueMemberships,
    leagueInvitations,
    leaguePayments,
    leagueChampionshipYears,
    squads,
    squadMemberships,
    squadOwnerInvitations,
    invitationEmailTransaction,
    emailChangeTransaction,
    membershipTransaction,
    leagueJoinTransaction,
    leagueCupSettingsTransaction,
    contests,
    contestConfigurations,
    contestConfigTemplates,
    contestEntries,
    contestEntryPicks,
    contestEntryPickWriter,
    contestEntryRoundMatchPredictions,
    contestEntryStandings,
    contestEntrySlotStandings,
    standingsEmailPositions,
    contestLeaderboardSnapshots,
    contestExpansions,
    contestResettles,
    squares,
    cups,
    championships,
    championshipYears,
    championshipProfiles,
    pointsProfiles,
    platformPricingProfiles,
    platformTierProfiles,
    platformRatingProfiles,
    platformScoringProfiles,
    platformRuntimeConfig,
    playerRatings,
    playerTierSets,
    gamePlayerScores,
    gamePlayerStats,
    participants,
    participantProviderMappings,
    sports,
    sportLeagues,
    sportLeagueSeasons,
    sportLeagueRosters,
    sportLeagueOverviews,
    sportLeaguePages,
    sportEvents,
    sportEventRounds,
    sportEventRoundMatches,
    sportEventRoundMatchGames,
    sportEventParticipants,
    sportEventSlotTiers,
    sportEventSlotParticipantValuations,
    sportEventContests,
    fieldGames,
    bracketSeats,
    seasonCompetitionStatuses,
    adminOverrides,
    slotStatuses,
    slotTiebreakers,
    scopeLocks,
    slotNamePatterns,
    clutchCardOfferings,
    pollRanks,
    eventPages,
    emailMessages,
    emailOptOuts,
    emailSuppressions,
    backgroundJobs,
    providerSettings,
    providerDocuments,
    providerDefinitionMappings,
    providerSyncRuns,
    providerSyncFindings,
    providerRemap,
    syncDueWork,
    upcomingStarts,
    customers,
  };
}

/** What the composition root hands to a module's factory or a route plugin: ports only, each built once. */
export type Adapters = Readonly<ReturnType<typeof buildAdapters>>;
