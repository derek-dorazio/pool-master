// The one place that builds a database adapter (rules/architecture-principles.md §4 *The target shape*).

import type { AppDatabase } from '../core/unit-of-work';
import type {
  BracketSeatRepository,
  ClutchCardOfferingReader,
  ContestConfigTemplateRepository,
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryPickWriter,
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestRepository,
  ContestResettleRepository,
  ContestSquaresRepository,
  FieldGameRepository,
  GamePlayerScoreRepository,
  GamePlayerStatRepository,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
  PlayerRatingRepository,
  PlayerTierSetRepository,
  ProviderRemapRepository,
  SeasonCompetitionStatusRepository,
  SlotNamePatternRepository,
  SlotStatusRepository,
  SlotTiebreakerRepository,
  ScopeLocks,
  SportEventContestReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SlotResultsBatchRepository,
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
  StandingsEmailPositionRepository,
  SyncDueWorkReader,
  UpcomingStartsReader,
} from '@poolmaster/shared/db';
import { PrismaBracketSeatRepository } from '../adapters/prisma-bracket-seat-repository';
import { PrismaClutchCardOfferingReader } from '../adapters/prisma-clutch-card-offering-reader';
import { PrismaContestEntryPickRepository } from '../adapters/prisma-contest-entry-pick-repository';
import { PrismaContestEntryPickWriter } from '../adapters/prisma-contest-entry-pick-writer';
import { PrismaContestEntryRepository, PrismaStandingsEmailPositionRepository } from '../adapters/prisma-contest-entry-repository';
import { PrismaContestEntryRoundMatchPredictionRepository } from '../adapters/prisma-contest-entry-round-match-prediction-repository';
import { PrismaContestEntryStandingRepository, PrismaContestEntrySlotStandingRepository } from '../adapters/prisma-contest-entry-standing-repository';
import { PrismaContestConfigurationRepository, PrismaContestConfigTemplateRepository } from '../adapters/prisma-contest-management-repositories';
import { PrismaContestRepository } from '../adapters/prisma-contest-repository';
import { PrismaContestResettleRepository } from '../adapters/prisma-contest-resettle-repository';
import { PrismaFieldGameRepository } from '../adapters/prisma-field-game-repositories';
import { PrismaGamePlayerScoreRepository } from '../adapters/prisma-game-player-score-repository';
import { PrismaGamePlayerStatRepository } from '../adapters/prisma-game-player-stat-repository';
import { PrismaSlotResultsBatchRepository, PrismaSportEventRoundMatchRepository, PrismaSportEventRoundMatchGameRepository } from '../adapters/prisma-match-repositories';
import { PrismaSportLeagueParticipantProviderMappingRepository } from '../adapters/prisma-sport-league-participant-provider-mapping-repository';
import { PrismaSportLeagueParticipantRepository } from '../adapters/prisma-sport-league-participant-repository';
import { PrismaPlayerRatingRepository } from '../adapters/prisma-player-rating-repository';
import { PrismaPlayerTierSetRepository } from '../adapters/prisma-player-tier-set-repository';
import { PrismaProviderRemapRepository } from '../adapters/prisma-provider-remap-repository';
import { PrismaSeasonCompetitionStatusRepository } from '../adapters/prisma-season-competition-status-repository';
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
import { PrismaSquaresRepository } from '../adapters/prisma-squares-repository';
import { PrismaSyncDueWorkReader } from '../adapters/prisma-sync-due-work-reader';
import { PrismaUpcomingStartsReader } from '../adapters/prisma-upcoming-starts-reader';
import { RowLocks } from '../adapters/row-locks';
import type { RepositoryClient } from '../core/repository-client';

/**
 * Builds every repository, reader and transaction adapter whose data has no owner builder yet
 * (#3975), once, over the one client. A kind of data that gets its owner in `composition/owners.ts`
 * leaves this function and its keys leave `Adapters`; no key is added here again.
 *
 * Each is declared as its port, so what the root hands out is the port and nothing an adapter
 * class adds to it. No logic belongs here: one construction per line.
 */
export function buildAdapters(fullClient: AppDatabase) {
  // Every adapter holds the client without raw statements; only the locks hold the full one (#3154).
  const prisma: RepositoryClient = fullClient;
  const locks = new RowLocks(fullClient);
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
  const contestResettles: ContestResettleRepository = new PrismaContestResettleRepository(prisma);
  const squares: ContestSquaresRepository = new PrismaSquaresRepository(prisma, locks);
  const playerRatings: PlayerRatingRepository = new PrismaPlayerRatingRepository(prisma, locks);
  const playerTierSets: PlayerTierSetRepository = new PrismaPlayerTierSetRepository(prisma);
  const gamePlayerScores: GamePlayerScoreRepository = new PrismaGamePlayerScoreRepository(prisma);
  const gamePlayerStats: GamePlayerStatRepository = new PrismaGamePlayerStatRepository(prisma, locks);
  const participants: SportLeagueParticipantRepository = new PrismaSportLeagueParticipantRepository(prisma, locks);
  const participantProviderMappings: SportLeagueParticipantProviderMappingRepository = new PrismaSportLeagueParticipantProviderMappingRepository(prisma);
  const sports: SportRepository = new PrismaSportRepository(prisma);
  const sportLeagues: SportLeagueRepository = new PrismaSportLeagueRepository(prisma, locks);
  const sportLeagueSeasons: SportLeagueSeasonRepository = new PrismaSportLeagueSeasonRepository(prisma);
  const sportLeagueRosters: SportLeagueRosterRepository = new PrismaSportLeagueRosterRepository(prisma, locks);
  const sportLeagueOverviews: SportLeagueOverviewReader = new PrismaSportLeagueOverviewReader(prisma);
  const sportLeaguePages: SportLeaguePageReader = new PrismaSportLeaguePageReader(prisma);
  const sportEvents: SportEventRepository = new PrismaSportEventRepository(prisma);
  const sportEventRounds: SportEventRoundRepository = new PrismaSportEventRoundRepository(prisma);
  const sportEventRoundMatches: SportEventRoundMatchRepository = new PrismaSportEventRoundMatchRepository(prisma);
  const slotResultsBatch: SlotResultsBatchRepository = new PrismaSlotResultsBatchRepository(prisma);
  const sportEventRoundMatchGames: SportEventRoundMatchGameRepository = new PrismaSportEventRoundMatchGameRepository(prisma);
  const sportEventParticipants: SportEventParticipantRepository = new PrismaSportEventParticipantRepository(prisma);
  const sportEventSlotTiers: SportEventSlotTierRepository = new PrismaSportEventSlotTierRepository(prisma);
  const sportEventSlotParticipantValuations: SportEventSlotParticipantValuationRepository = new PrismaSportEventSlotParticipantValuationRepository(prisma);
  const sportEventContests: SportEventContestReader = new PrismaSportEventContestReader(prisma);
  const fieldGames: FieldGameRepository = new PrismaFieldGameRepository(prisma);
  const bracketSeats: BracketSeatRepository = new PrismaBracketSeatRepository(prisma);
  const seasonCompetitionStatuses: SeasonCompetitionStatusRepository = new PrismaSeasonCompetitionStatusRepository(prisma, locks);
  // The one way a scope's row is locked (#3555): the services' port, and the standing-override read's lock.
  const scopeLocks: ScopeLocks = new PrismaScopeLocks(locks);
  const slotStatuses: SlotStatusRepository = new PrismaSlotStatusRepository(prisma);
  const slotTiebreakers: SlotTiebreakerRepository = new PrismaSlotTiebreakerRepository(prisma);
  const slotNamePatterns: SlotNamePatternRepository = new PrismaSlotNamePatternRepository(prisma);
  const clutchCardOfferings: ClutchCardOfferingReader = new PrismaClutchCardOfferingReader(prisma, locks);
  const providerRemap: ProviderRemapRepository = new PrismaProviderRemapRepository(prisma);
  const syncDueWork: SyncDueWorkReader = new PrismaSyncDueWorkReader(prisma);
  const upcomingStarts: UpcomingStartsReader = new PrismaUpcomingStartsReader(prisma);
  return {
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
    contestResettles,
    squares,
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
    slotResultsBatch,
    sportEventRoundMatchGames,
    sportEventParticipants,
    sportEventSlotTiers,
    sportEventSlotParticipantValuations,
    sportEventContests,
    fieldGames,
    bracketSeats,
    seasonCompetitionStatuses,
    slotStatuses,
    slotTiebreakers,
    scopeLocks,
    slotNamePatterns,
    clutchCardOfferings,
    providerRemap,
    syncDueWork,
    upcomingStarts,
  };
}

/** What the composition root hands to a module's factory or a route plugin: ports only, each built once. */
export type Adapters = Readonly<ReturnType<typeof buildAdapters>>;
