// Where each kind of data gets its one owner (#3975; rules/architecture-rules.md §5 *The service, layer by layer*).

import type {
  AdminOverrideRepository,
  AdminOverrideSyncEffectWriter,
  BackgroundJobRepository,
  JobRunnerDelivery,
  BracketSeatRepository,
  ChampionshipEventReader,
  ChampionshipProfileRepository,
  ChampionshipSeasonReader,
  ChampionshipYearRepository,
  ClosedYearReader,
  ClutchCardLeagueRepository,
  ContestSetupRepository,
  ContestConfigurationRepository,
  ContestDeletes,
  ContestRepository,
  ContestEntryPickRepository,
  ContestEntryRepository,
  ContestEntryPickWriter,
  ContestEntryReminderSendRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestExpansionRepository,
  ContestFinishRepository,
  ContestResettleRepository,
  ContestSquaresRepository,
  ContestYearReader,
  CrownedCupReader,
  CupContestReader,
  CupRepository,
  EmailChangeUndoTokenRepository,
  EmailMessageDelivery,
  EmailMessageRepository,
  EmailOptOutRepository,
  EmailSuppressionRepository,
  EventNameReader,
  EventPageRepository,
  EventSeasonReader,
  FieldGameRepository,
  FinalContestReader,
  GamePlayerStatRepository,
  LeagueChampionshipYearRepository,
  LeagueFavoriteSportLeagueRepository,
  LeagueFeatureSwitchRepository,
  LeagueInvitationRepository,
  LeagueMembershipRepository,
  LeaguePaymentRepository,
  LeagueRepository,
  LeagueSetupGuideRepository,
  PasswordResetTokenRepository,
  PlatformLockProfileRepository,
  PlatformRatingProfileRepository,
  PlayerRatingRepository,
  PlatformRuntimeConfigRepository,
  PlatformScoringProfileRepository,
  PlatformTierProfileRepository,
  PlayerPickContestReader,
  PlayerTierSetRepository,
  PointsProfileRepository,
  ProviderDefinitionMappingRepository,
  ProviderDocumentRepository,
  ProviderSettingsRepository,
  ProviderSyncFindingRepository,
  ProviderSyncRunRepository,
  RefreshTokenRepository,
  RemapCatalogRepository,
  RemapEventRepository,
  RemapParticipantReader,
  Owner,
  SeasonCompetitionStatusRepository,
  SeatPickVoidWriter,
  SetTemplateReader,
  SlotDefinitionReader,
  SlotPlayReader,
  SlotPlayWriter,
  SlotStatusRepository,
  SlotTiebreakerRepository,
  SportEventContestReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
  SportLeagueRepository,
  SportLeagueRosterRepository,
  SportLeagueSeasonRepository,
  SportLeagueEventReader,
  SportLeagueStructureReader,
  SportRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
  StandingsEmailPositionRepository,
  StartWatchGameReader,
  SyncDueCatalogReader,
  SyncDueEventReader,
  UserCredentialsRepository,
  UserRepository,
  PickedPlayReader,
  WeekPollReader,
  WeekPollWriter,
  GamePlayerScoreRepository,
  SlotResultsBatchRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
} from '@poolmaster/shared/db';
import { DueRowClaims } from '../adapters/due-row-claims';
import { PrismaAdminOverrideRepository, PrismaAdminOverrideSyncEffectWriter } from '../adapters/prisma-admin-override-repository';
import { PrismaJobItemRepository } from '../adapters/prisma-job-item-repository';
import { PrismaBackgroundJobRepository } from '../adapters/prisma-background-job-repository';
import { PrismaBracketSeatRepository } from '../adapters/prisma-bracket-seat-repository';
import { PrismaChampionshipEventReader } from '../adapters/prisma-championship-event-reader';
import { PrismaChampionshipSeasonReader } from '../adapters/prisma-championship-season-reader';
import { PrismaChampionshipYearRepository } from '../adapters/prisma-championship-year-repository';
import { PrismaClosedYearReader } from '../adapters/prisma-closed-year-reader';
import { PrismaClutchCardLeagueRepository } from '../adapters/prisma-clutch-card-league-repository';
import { PrismaContestSetupRepository, PrismaContestConfigurationRepository } from '../adapters/prisma-contest-management-repositories';
import { ContestConfigurationRows, TemplateConfigurationRows } from '../adapters/configuration-rows';
import { PrismaContestDeletes } from '../adapters/prisma-contest-deletes';
import { PrismaContestRepository, type ContestRepositoryDeps } from '../adapters/prisma-contest-repository';
import { PrismaContestEntryReminderSendRepository } from '../adapters/prisma-contest-entry-reminder-send-repository';
import { PrismaContestEntryRepository, PrismaStandingsEmailPositionRepository, type ContestEntryRepositoryDeps } from '../adapters/prisma-contest-entry-repository';
import { PrismaContestEntrySlotStandingRepository, PrismaContestEntryStandingRepository } from '../adapters/prisma-contest-entry-standing-repository';
import { PrismaContestExpansionRepository } from '../adapters/prisma-contest-expansion-repository';
import {
  backgroundJobTypeDefinitions,
  contestTypeDefinitions,
  leaguePaymentKindDefinitions,
  leaguePlanDefinitions,
  planFeatureDefinitions,
  emailTemplateDefinitions,
  pricingProfileDefinitions,
  scoringFamilyDefinitions,
  slotKindDefinitions,
  syncFindingActionDefinitions,
  syncWriteDispositionDefinitions,
  syncFindingKindDefinitions,
} from './definitions';
import { PrismaContestFinishRepository } from '../adapters/prisma-contest-finish-repository';
import { PrismaContestResettleRepository } from '../adapters/prisma-contest-resettle-repository';
import { PrismaContestYearReader } from '../adapters/prisma-contest-year-reader';
import { PrismaCrownedCupReader } from '../adapters/prisma-crowned-cup-reader';
import { PrismaCupContestReader } from '../adapters/prisma-cup-contest-reader';
import { PrismaCupRepository } from '../adapters/prisma-cup-repository';
import { PrismaEmailChangeUndoTokenRepository } from '../adapters/prisma-email-change-undo-token-repository';
import { PrismaEmailMessageRepository } from '../adapters/prisma-email-message-repository';
import { PrismaEmailOptOutRepository } from '../adapters/prisma-email-opt-out-repository';
import { PrismaEmailSuppressionRepository } from '../adapters/prisma-email-suppression-repository';
import { PrismaEventNameReader } from '../adapters/prisma-event-name-reader';
import { PrismaEventPageRepository } from '../adapters/prisma-event-page-repository';
import { PrismaEventSeasonReader } from '../adapters/prisma-event-season-reader';
import { PrismaFieldGameRepository, type FieldGameRepositoryDeps } from '../adapters/prisma-field-game-repositories';
import { PrismaFinalContestReader } from '../adapters/prisma-final-contest-reader';
import { PrismaGamePlayerStatRepository } from '../adapters/prisma-game-player-stat-repository';
import { PrismaLeagueChampionshipYearRepository } from '../adapters/prisma-league-championship-year-repository';
import { PrismaLeagueFavoriteSportLeagueRepository } from '../adapters/prisma-league-favorite-sport-league-repository';
import { PrismaLeagueFeatureSwitchRepository } from '../adapters/prisma-league-feature-switch-repository';
import { PrismaLeagueInvitationRepository } from '../adapters/prisma-league-invitation-repository';
import { PrismaLeagueMembershipRepository } from '../adapters/prisma-league-membership-repository';
import { PrismaLeaguePaymentRepository } from '../adapters/prisma-league-payment-repository';
import { PrismaLeagueRepository } from '../adapters/prisma-league-repository';
import { PrismaLeagueSetupGuideRepository } from '../adapters/prisma-league-setup-guide-repository';
import { PrismaPasswordResetTokenRepository } from '../adapters/prisma-password-reset-token-repository';
import { PrismaPlayerTierSetRepository } from '../adapters/prisma-player-tier-set-repository';
import { PrismaPlatformLockProfileRepository } from '../adapters/prisma-platform-lock-profile-repository';
import { PrismaPlayerRatingRepository } from '../adapters/prisma-player-rating-repository';
import { PrismaPlatformRatingProfileRepository } from '../adapters/prisma-platform-rating-profile-repository';
import { PrismaPlatformRuntimeConfigRepository } from '../adapters/prisma-platform-runtime-config-repository';
import { PrismaPlatformScoringProfileRepository } from '../adapters/prisma-platform-scoring-profile-repository';
import { PrismaChampionshipProfileRepository, PrismaPointsProfileRepository } from '../adapters/prisma-points-profile-repositories';
import { PrismaPlatformTierProfileRepository } from '../adapters/prisma-profile-repositories';
import { PrismaPlayerPickContestReader } from '../adapters/prisma-player-pick-contest-reader';
import { PrismaProviderDefinitionMappingRepository } from '../adapters/prisma-provider-definition-mapping-repository';
import { PrismaProviderDocumentRepository } from '../adapters/prisma-provider-document-repository';
import { PrismaProviderSettingsRepository } from '../adapters/prisma-provider-settings-repository';
import { PrismaProviderSyncFindingRepository, type ProviderSyncFindingRepositoryDeps } from '../adapters/prisma-provider-sync-finding-repository';
import { PrismaProviderSyncRunRepository } from '../adapters/prisma-provider-sync-run-repository';
import { PrismaRefreshTokenRepository } from '../adapters/prisma-refresh-token-repository';
import { PrismaRemapCatalogRepository } from '../adapters/prisma-remap-catalog-repository';
import { PrismaRemapEventRepository } from '../adapters/prisma-remap-event-repository';
import { PrismaRemapParticipantReader } from '../adapters/prisma-remap-participant-reader';
import { PrismaSeasonCompetitionStatusRepository } from '../adapters/prisma-season-competition-status-repository';
import { PrismaSeatPickVoidWriter } from '../adapters/prisma-seat-pick-void-writer';
import { PrismaSlotDefinitionReader } from '../adapters/prisma-slot-definition-reader';
import { PrismaSlotPlayReader, PrismaSlotPlayWriter } from '../adapters/prisma-slot-play-reader';
import { PrismaSlotStatusRepository } from '../adapters/prisma-slot-status-repository';
import { PrismaSportEventParticipantRepository, PrismaSportEventRepository, PrismaSportEventRoundRepository, PrismaSportLeagueRepository, PrismaSportRepository, type EventRowDeps } from '../adapters/prisma-sport-catalog-repositories';
import { PrismaSetTemplateReader } from '../adapters/prisma-set-template-reader';
import { PrismaSportEventSlotParticipantValuationRepository } from '../adapters/prisma-sport-event-slot-participant-valuation-repository';
import { PrismaSportEventSlotTierRepository } from '../adapters/prisma-sport-event-slot-tier-repository';
import { PrismaSlotTiebreakerRepository } from '../adapters/prisma-slot-tiebreaker-repository';
import { PrismaSportEventContestReader } from '../adapters/prisma-sport-event-contest-reader';
import { PrismaSportLeagueParticipantProviderMappingRepository } from '../adapters/prisma-sport-league-participant-provider-mapping-repository';
import { PrismaSportLeagueParticipantRepository, type ParticipantWriterDeps } from '../adapters/prisma-sport-league-participant-repository';
import { PrismaSportLeagueRosterRepository } from '../adapters/prisma-sport-league-roster-repository';
import { PrismaSportLeagueSeasonRepository } from '../adapters/prisma-sport-league-season-repository';
import { PrismaSquaresRepository } from '../adapters/prisma-squares-repository';
import { PrismaSquadMembershipRepository } from '../adapters/prisma-squad-membership-repository';
import { PrismaSquadOwnerInvitationRepository } from '../adapters/prisma-squad-owner-invitation-repository';
import { PrismaSquadRepository } from '../adapters/prisma-squad-repository';
import { PrismaStartWatchGameReader } from '../adapters/prisma-start-watch-game-reader';
import { PrismaSportLeagueEventReader } from '../adapters/prisma-sport-league-event-reader';
import { PrismaSportLeagueStructureReader } from '../adapters/prisma-sport-league-structure-reader';
import { PrismaSyncDueCatalogReader } from '../adapters/prisma-sync-due-catalog-reader';
import { PrismaSyncDueEventReader } from '../adapters/prisma-sync-due-event-reader';
import { PrismaUserCredentialsRepository } from '../adapters/prisma-user-credentials-repository';
import { PrismaUserRepository } from '../adapters/prisma-user-repository';
import { PrismaContestEntryPickRepository } from '../adapters/prisma-contest-entry-pick-repository';
import { PrismaContestEntryPickWriter } from '../adapters/prisma-contest-entry-pick-writer';
import { PrismaContestEntryRoundMatchPredictionRepository } from '../adapters/prisma-contest-entry-round-match-prediction-repository';
import { PrismaPickedPlayReader } from '../adapters/prisma-picked-play-reader';
import { PrismaWeekPollReader } from '../adapters/prisma-week-poll-reader';
import { PrismaWeekPollWriter } from '../adapters/prisma-week-poll-writer';
import { RowLocks } from '../adapters/row-locks';
import type { SystemTuning } from '../core/config';
import type { LeagueMembershipCache } from '../core/league-membership-cache';
import type { Prisma } from '@prisma/client';
import type { OwnedClient, RepositoryClient } from '../core/repository-client';
import type { AppDatabase } from '../core/unit-of-work';
import type { ClientFor, ConfigurationRowClient, ConfigurationRowModel, ContestClient, ContestModel, ModelsOf, TemplateClient, TemplateModel } from './model-owners';
import { type MatchRowDeps, PrismaSlotResultsBatchRepository, PrismaSportEventRoundMatchGameRepository, PrismaSportEventRoundMatchRepository } from '../adapters/prisma-match-repositories';
import { PrismaGamePlayerScoreRepository } from '../adapters/prisma-game-player-score-repository';

/** What the events owner is handed of other owners: the named reads an event is answered with, and the named writes its own writers call. */
export interface EventsOwnerDeps extends EventRowDeps, FieldGameRepositoryDeps, MatchRowDeps {
  /** The admin overrides on an event's rows, its field rows' and its matches'. */
  readonly overrides: EventRowDeps['overrides'] & MatchRowDeps['overrides'];
  /** The sport catalog owner's answers about an event's Season, league and Season slots. */
  readonly seasons: EventSeasonReader;
  /** The events' row lock, and the lock a Game's box score write takes. */
  readonly locks: Pick<RowLocks, 'gamePlayerStatsOf' | 'sportEventsAtOnce'>;
  /** The names of events, which the provider data owner is handed too, so they are built before both. */
  readonly eventNames: EventNameReader;
}

/** The first part of the events owner, names only: other owners read them before the rest of it can be built. */
function buildEventNamesOwner(client: ClientFor<'events'>) {
  const eventNames: EventNameReader = new PrismaEventNameReader(client);
  return { eventNames };
}

/**
 * The events owner: the one place an adapter over the events tables is built, from a client that
 * holds those tables and no other (`ClientFor<'events'>`). It returns its named readers and
 * writers and nothing else, so no other code holds an events adapter or its client: a service of
 * any module, the events module's own included, is given one of these or nothing.
 *
 * A reader here is the port itself where each of its methods already answers one question with a
 * type shaped for it (the week polls); a reader class is written only where an answer is computed
 * from rows or joins reads. No logic belongs here: one construction per line.
 *
 * What an event asks of its Season, its league and its Season slots is the sport catalog's
 * (`EventSeasonReader`), and what contests ask of an event the contests owner's (#3993).
 */
function buildEventsOwner(client: ClientFor<'events'>, deps: EventsOwnerDeps) {
  const weekPolls: WeekPollReader = new PrismaWeekPollReader(client);
  const weekPollWriter: WeekPollWriter = new PrismaWeekPollWriter(client, deps.overrideSyncEffects);
  const championshipEvents: ChampionshipEventReader = new PrismaChampionshipEventReader(client);
  const slotPlays: SlotPlayReader = new PrismaSlotPlayReader(client);
  const startWatchGames: StartWatchGameReader = new PrismaStartWatchGameReader(client);
  const syncDueEvents: SyncDueEventReader = new PrismaSyncDueEventReader(client, contestTypeDefinitions);
  const remapEvents: RemapEventRepository = new PrismaRemapEventRepository(client);
  const sportLeagueEvents: SportLeagueEventReader = new PrismaSportLeagueEventReader(client);
  const slotPlayWriter: SlotPlayWriter = new PrismaSlotPlayWriter(client);
  const playerTierSets: PlayerTierSetRepository = new PrismaPlayerTierSetRepository(client, deps.jobQueue);
  const slotTiebreakers: SlotTiebreakerRepository = new PrismaSlotTiebreakerRepository(client, deps.jobQueue);
  const gamePlayerStats: GamePlayerStatRepository = new PrismaGamePlayerStatRepository(client, deps.locks, deps.overrideSyncEffects);
  const pickedPlays: PickedPlayReader = new PrismaPickedPlayReader(client);
  const sportEventSlotTiers: SportEventSlotTierRepository = new PrismaSportEventSlotTierRepository(client);
  const sportEventSlotParticipantValuations: SportEventSlotParticipantValuationRepository = new PrismaSportEventSlotParticipantValuationRepository(client, deps.overrideSyncEffects);
  const sportEventRoundMatches: SportEventRoundMatchRepository = new PrismaSportEventRoundMatchRepository(client, deps);
  const sportEventRoundMatchGames: SportEventRoundMatchGameRepository = new PrismaSportEventRoundMatchGameRepository(client, deps);
  const slotResultsBatch: SlotResultsBatchRepository = new PrismaSlotResultsBatchRepository(client, deps);
  const sportEvents: SportEventRepository = new PrismaSportEventRepository(client, deps);
  const sportEventRounds: SportEventRoundRepository = new PrismaSportEventRoundRepository(client, deps);
  const sportEventParticipants: SportEventParticipantRepository = new PrismaSportEventParticipantRepository(client, deps);
  const fieldGames: FieldGameRepository = new PrismaFieldGameRepository(client, deps);
  return { pickedPlays, sportEvents, sportEventRoundMatches, sportEventRoundMatchGames, slotResultsBatch, sportEventRounds, sportEventParticipants, fieldGames, weekPolls, weekPollWriter, eventNames: deps.eventNames, championshipEvents, slotPlays, startWatchGames, syncDueEvents, remapEvents, sportLeagueEvents, slotPlayWriter, sportEventSlotTiers, sportEventSlotParticipantValuations, playerTierSets, slotTiebreakers, gamePlayerStats };
}

/**
 * The player scores owner: each player's composite score in each Game. The Games and their stats are
 * the events', the composites the profiles', and which contests score by one the contests'
 * (`GamePlayerScoreService` and `CompositeTotalsReader` join them).
 */
function buildPlayerScoresOwner(client: ClientFor<'playerScores'>) {
  const gamePlayerScores: GamePlayerScoreRepository = new PrismaGamePlayerScoreRepository(client);
  return { gamePlayerScores };
}

/**
 * The profiles owner: the platform's tier, points, championship, lock, rating and scoring
 * profiles. A row that names a profile is its own owner's, so how many leagues or event slots name
 * one is asked of the sport catalog and the events. Pricing profiles are fixed in code (#4427): the
 * definition reader is handed on beside the others.
 */
function buildProfilesOwner(client: ClientFor<'profiles'>) {
  const platformTierProfiles: PlatformTierProfileRepository = new PrismaPlatformTierProfileRepository(client);
  const platformScoringProfiles: PlatformScoringProfileRepository = new PrismaPlatformScoringProfileRepository(client);
  const platformRatingProfiles: PlatformRatingProfileRepository = new PrismaPlatformRatingProfileRepository(client);
  const platformLockProfiles: PlatformLockProfileRepository = new PrismaPlatformLockProfileRepository(client);
  const pointsProfiles: PointsProfileRepository = new PrismaPointsProfileRepository(client);
  const championshipProfiles: ChampionshipProfileRepository = new PrismaChampionshipProfileRepository(client);
  return { platformTierProfiles, pricingProfileDefinitions, platformScoringProfiles, platformRatingProfiles, platformLockProfiles, pointsProfiles, championshipProfiles };
}

/**
 * The event pages owner: the public pages' own rows and their offers'. `EventPageReader` joins
 * them to the leagues and contest setups they name.
 */
function buildEventPagesOwner(client: ClientFor<'eventPages'>) {
  const eventPages: EventPageRepository = new PrismaEventPageRepository(client);
  return { eventPages };
}

/**
 * The email owner: what each system email is (#4441), each one sent with what it was about, and who
 * is not emailed. `emailDelivery` is the sender's side of the outbox (#4594): only the email sender
 * is handed it, so it is not among `modulePorts`.
 */
function buildEmailOwner(client: ClientFor<'email'>, claims: DueRowClaims) {
  const outbox = new PrismaEmailMessageRepository(client, claims);
  const emailMessages: EmailMessageRepository = outbox;
  const emailDelivery: EmailMessageDelivery = outbox;
  const emailOptOuts: EmailOptOutRepository = new PrismaEmailOptOutRepository(client);
  const emailSuppressions: EmailSuppressionRepository = new PrismaEmailSuppressionRepository(client);
  return { emailMessages, emailDelivery, emailOptOuts, emailSuppressions, emailTemplateDefinitions };
}

/**
 * The job queue owner: the queued jobs the runner claims, and what each job type is (#4422). It
 * answers the job table's two ports apart (#4552): the record port for application code and the
 * delivery port for the job runner.
 * Another owner's writer is handed `enqueueAll` alone, which queues a job in the unit of work of
 * the change that caused it.
 */
function buildJobQueueOwner(client: ClientFor<'jobQueue'>, claims: DueRowClaims, tuning: SystemTuning) {
  const limits = { errorMaxChars: tuning.jobs.errorMaxChars };
  const adapter = new PrismaBackgroundJobRepository(client, claims, limits, backgroundJobTypeDefinitions, new PrismaJobItemRepository(client, claims, limits));
  // The record port: what every service, handler, route and sweep is handed.
  const backgroundJobs: BackgroundJobRepository = adapter;
  // The delivery port (#4552): `index.ts` hands it to the job runner and to nothing else.
  const jobDelivery: JobRunnerDelivery = adapter;
  return { backgroundJobs, jobDelivery, backgroundJobTypeDefinitions };
}

/**
 * The provider data owner: the providers and their leagues, the documents loaded for them, the
 * mapping of a league's definitions to a provider's values, the sync runs and their findings. What
 * a document or a mapping names of a league is asked of the sport catalog, the participants and
 * the events.
 */
function buildIngestionOwner(client: ClientFor<'ingestion'>, deps: Omit<ProviderSyncFindingRepositoryDeps, 'kindDefinitions'> & { readonly locks: RowLocks }) {
  const providerSettings: ProviderSettingsRepository = new PrismaProviderSettingsRepository(client, deps.locks);
  const providerDocuments: ProviderDocumentRepository = new PrismaProviderDocumentRepository(client, deps.jobQueue);
  const providerDefinitionMappings: ProviderDefinitionMappingRepository = new PrismaProviderDefinitionMappingRepository(client);
  const providerSyncRuns: ProviderSyncRunRepository = new PrismaProviderSyncRunRepository(client, deps.jobQueue);
  const providerSyncFindings: ProviderSyncFindingRepository = new PrismaProviderSyncFindingRepository(client, { ...deps, kindDefinitions: syncFindingKindDefinitions });
  return { providerSettings, providerDocuments, providerDefinitionMappings, providerSyncRuns, providerSyncFindings, syncFindingKindDefinitions, syncFindingActionDefinitions, syncWriteDispositionDefinitions };
}

/**
 * The admin overrides owner: every value a root admin holds by hand, and the one write of what a
 * sync does to them, which each fact's owner is handed. It holds the ids of each override's place;
 * what a place is called is asked of the owner of its row (`AdminOverridePlaces`).
 */
function buildAdminOverridesOwner(client: ClientFor<'adminOverrides'>, locks: RowLocks) {
  const adminOverrides: AdminOverrideRepository = new PrismaAdminOverrideRepository(client, locks);
  const syncEffects: AdminOverrideSyncEffectWriter = new PrismaAdminOverrideSyncEffectWriter(client);
  return { adminOverrides, syncEffects };
}

/**
 * The participants owner: a sport league's competitors, each provider's id for them, and each
 * Season's rosters. A team's row in a Season is the sport catalog's, a place on an event's field
 * the events', and a provider's name and codes the provider data's: each is asked of its owner by
 * id, and the services join the answers.
 */
function buildParticipantsOwner(client: ClientFor<'participants'>, deps: ParticipantWriterDeps) {
  const participants: SportLeagueParticipantRepository = new PrismaSportLeagueParticipantRepository(client, deps);
  const participantProviderMappings: SportLeagueParticipantProviderMappingRepository = new PrismaSportLeagueParticipantProviderMappingRepository(client, deps.jobQueue);
  const sportLeagueRosters: SportLeagueRosterRepository = new PrismaSportLeagueRosterRepository(client, deps);
  const playerRatings: PlayerRatingRepository = new PrismaPlayerRatingRepository(client, deps);
  const remapParticipants: RemapParticipantReader = new PrismaRemapParticipantReader(client);
  return { participants, participantProviderMappings, sportLeagueRosters, playerRatings, remapParticipants };
}

/** What the platform owner is handed besides its client. */
export interface PlatformOwnerDeps {
  /** The lock a save of the settings takes on their row. */
  readonly locks: RowLocks;
  /** The job queue owner's write of the jobs a saved setting starts. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
}

/** The platform owner: the runtime settings and the log of their changes. */
function buildPlatformOwner(client: ClientFor<'platform'>, { locks, jobQueue }: PlatformOwnerDeps) {
  const platformRuntimeConfig: PlatformRuntimeConfigRepository = new PrismaPlatformRuntimeConfigRepository(client, locks, jobQueue);
  return { platformRuntimeConfig };
}

/**
 * The repository client with the delegates of `Models` and no other. This is the one cast of the
 * owner hold (#4020): `OwnedClient` is derived from `RepositoryClient` by mapping, so it only takes
 * abilities away (other models' delegates, and other models' rows in a write's data) and names
 * nothing the real client lacks. TypeScript cannot see that by itself, because Prisma's write
 * methods are generic over their own argument types and a generic method is not assignable to one
 * whose arguments are narrowed by a second generic. No adapter and no owner builder casts.
 */
function ownedClient<Models extends Prisma.ModelName>(client: RepositoryClient): OwnedClient<Models> {
  return client as OwnedClient<Models>;
}

/** The repository client as one owner's adapters hold it. */
function clientFor<O extends Owner>(client: RepositoryClient): ClientFor<O> {
  return ownedClient<ModelsOf<O>>(client);
}

/** The contests owner's three clients (#4044): what its contests', its templates' and its shared rules and scoring tables' adapters hold. */
interface ContestsClients {
  readonly contest: ContestClient;
  readonly template: TemplateClient;
  readonly configurationRow: ConfigurationRowClient;
}

/** The repository client as the contests owner's adapters hold it: one client for each side's tables. */
function contestsClientsOf(client: RepositoryClient): ContestsClients {
  return {
    contest: ownedClient<ContestModel>(client),
    template: ownedClient<TemplateModel>(client),
    configurationRow: ownedClient<ConfigurationRowModel>(client),
  };
}

/**
 * The championship owner (#3971, #3998): the global championship years, each league's closed ones
 * with everything their closes saved, and each squad's finish in a settled contest. The contests,
 * Seasons and squads they name are their owners' (`OpenChampionshipReader`, `TrophyContests` and
 * `SettleSeasons` join them).
 */
function buildChampionshipOwner(client: ClientFor<'championship'>, deps: { readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'> }) {
  const championshipYears: ChampionshipYearRepository = new PrismaChampionshipYearRepository(client);
  const leagueChampionshipYears: LeagueChampionshipYearRepository = new PrismaLeagueChampionshipYearRepository(client, deps.jobQueue);
  const closedYears: ClosedYearReader = new PrismaClosedYearReader(client, contestTypeDefinitions);
  const contestFinishes: ContestFinishRepository = new PrismaContestFinishRepository(client);
  return { championshipYears, leagueChampionshipYears, closedYears, contestFinishes };
}

/**
 * The cups owner (#3971, #3998): a league's cups, what their definitions count, the crowning, and
 * what a crowned one saved. An open cup's contests, finishes and slots are their owners'
 * (`OpenCupReader` joins them).
 */
function buildCupsOwner(client: ClientFor<'cups'>, locks: Pick<RowLocks, 'leagueAndTeams'>) {
  const cups: CupRepository = new PrismaCupRepository(client, locks);
  const crownedCups: CrownedCupReader = new PrismaCrownedCupReader(client);
  return { cups, crownedCups };
}

/**
 * The accounts owner (#3997): each person's account, and the password hash, which its own port alone
 * serves. The leagues and squads that name an account are their owners'.
 */
function buildUsersOwner(client: ClientFor<'users'>, locks: RowLocks) {
  const users: UserRepository = new PrismaUserRepository(client, locks);
  const userCredentials: UserCredentialsRepository = new PrismaUserCredentialsRepository(client);
  return { users, userCredentials };
}

/** The sign-in owner (#3997): the sessions and the mailed links of an account, which `UserRepository` answers. */
function buildAuthOwner(client: ClientFor<'auth'>) {
  const refreshTokens: RefreshTokenRepository = new PrismaRefreshTokenRepository(client);
  const passwordResetTokens: PasswordResetTokenRepository = new PrismaPasswordResetTokenRepository(client);
  const emailChangeUndoTokens: EmailChangeUndoTokenRepository = new PrismaEmailChangeUndoTokenRepository(client);
  return { refreshTokens, passwordResetTokens, emailChangeUndoTokens };
}

/** What the leagues owner is handed besides its client. */
export interface LeaguesOwnerDeps {
  readonly locks: RowLocks;
  /** The task's one league membership cache, which every read and change of a membership shares. */
  readonly leagueMembershipCache: LeagueMembershipCache;
  /** The job queue owner's write of the jobs a join starts. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
}

/**
 * The leagues owner (#3997): each pool league, who is in it, its invitations, favorites, switches
 * and setup guide. Who a member is, and a league's squads, contests and payments, are their owners'.
 */
function buildLeaguesOwner(client: ClientFor<'leagues'>, { locks, leagueMembershipCache, jobQueue }: LeaguesOwnerDeps) {
  const leagues: LeagueRepository = new PrismaLeagueRepository(client, locks);
  const leagueMemberships: LeagueMembershipRepository = new PrismaLeagueMembershipRepository(client, leagueMembershipCache, locks, jobQueue);
  const leagueInvitations: LeagueInvitationRepository = new PrismaLeagueInvitationRepository(client);
  const leagueFavoriteSportLeagues: LeagueFavoriteSportLeagueRepository = new PrismaLeagueFavoriteSportLeagueRepository(client);
  const leagueFeatureSwitches: LeagueFeatureSwitchRepository = new PrismaLeagueFeatureSwitchRepository(client);
  const leagueSetupGuides: LeagueSetupGuideRepository = new PrismaLeagueSetupGuideRepository(client);
  return { leagues, leagueMemberships, leagueInvitations, leagueFavoriteSportLeagues, leagueFeatureSwitches, leagueSetupGuides };
}

/**
 * The squads owner (#3997): each league's squads, their seats and the invitations to share one. Who
 * sits in a seat, and their role in the league, are the accounts' and the leagues' owners'
 * (`squadDetailsOf` joins them).
 */
function buildSquadsOwner(client: ClientFor<'squads'>, locks: RowLocks) {
  const squads: SquadRepository = new PrismaSquadRepository(client, locks);
  const squadMemberships: SquadMembershipRepository = new PrismaSquadMembershipRepository(client, locks);
  const squadOwnerInvitations: SquadOwnerInvitationRepository = new PrismaSquadOwnerInvitationRepository(client);
  return { squads, squadMemberships, squadOwnerInvitations };
}

/**
 * The billing owner (#3997): the contest expansions and the payment history lines. The contest,
 * payer and league a line names are their owners' (`PaymentHistoryService` joins them).
 */
function buildBillingOwner(client: ClientFor<'billing'>, locks: Pick<RowLocks, 'league' | 'contest'>) {
  const contestExpansions: ContestExpansionRepository = new PrismaContestExpansionRepository(client, locks);
  const leaguePayments: LeaguePaymentRepository = new PrismaLeaguePaymentRepository(client);
  return { contestExpansions, leaguePayments, leaguePaymentKindDefinitions, leaguePlanDefinitions, planFeatureDefinitions };
}

/** What the contests owner is handed besides its client. */
export interface ContestsOwnerDeps {
  readonly locks: Pick<RowLocks, 'contest' | 'contestEntry' | 'contests' | 'contestsAtOnce' | 'league' | 'squadForEntry' | 'leagueAndTeams'>;
  /** The job queue owner's write of the jobs that follow a contest's settlement or Re-settle. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** The billing owner's read of how far a contest is expanded, which its entry cap goes by. */
  readonly expansions: ContestEntryRepositoryDeps['expansions'];
  /** The sport catalog owner's read of the slots a league's listed contests cover. */
  readonly seasons: ContestRepositoryDeps['seasons'];
}

/**
 * The contests owner: contests, their rules and scoring, the setups they are made from, their
 * entries, picks and squares, and the results saved for them (#3995), with what the championship,
 * history and cups ask of them (#3998), the picks a play-in link's correction voids (#3994), what a
 * league's or a squad's delete does to them (#3997) and the entry reminders commissioners send by
 * hand (#4109). A setup's reads and writes are named for setups, so none is taken for a contest's own
 * rules. A league, squad, event or competitor these name is asked of its owner by id, or joined
 * through a select that owner exports, up from the contest's or setup's own row to its parent's.
 */
function buildContestsOwner({ contest: client, template, configurationRow }: ContestsClients, { locks, jobQueue, expansions, seasons }: ContestsOwnerDeps) {
  // A contest's writer of rules and scoring rows and a template's are never handed to the same adapter (#4044).
  const configurationRows = new ContestConfigurationRows(configurationRow);
  const contestSetups: ContestSetupRepository = new PrismaContestSetupRepository(template, new TemplateConfigurationRows(configurationRow), contestTypeDefinitions);
  const contestConfigurations: ContestConfigurationRepository = new PrismaContestConfigurationRepository(client, configurationRows);
  const contests: ContestRepository = new PrismaContestRepository(client, { configurationRows, locks, jobQueue, seasons, typeDefinitions: contestTypeDefinitions });
  const finalContests: FinalContestReader = new PrismaFinalContestReader(client, contestTypeDefinitions);
  const contestYears: ContestYearReader = new PrismaContestYearReader(client, contestTypeDefinitions);
  const cupContestRows: CupContestReader = new PrismaCupContestReader(client);
  const playerPickContests: PlayerPickContestReader = new PrismaPlayerPickContestReader(client, contestTypeDefinitions);
  const setTemplates: SetTemplateReader = new PrismaSetTemplateReader(template, contestTypeDefinitions);
  const seatPickVoids: SeatPickVoidWriter = new PrismaSeatPickVoidWriter(client);
  const contestDeletes: ContestDeletes = new PrismaContestDeletes(client, configurationRows, locks);
  const contestEntryStandings: ContestEntryStandingRepository = new PrismaContestEntryStandingRepository(client);
  const contestEntrySlotStandings: ContestEntrySlotStandingRepository = new PrismaContestEntrySlotStandingRepository(client, jobQueue);
  const standingsEmailPositions: StandingsEmailPositionRepository = new PrismaStandingsEmailPositionRepository(client);
  const contestResettles: ContestResettleRepository = new PrismaContestResettleRepository(client, jobQueue);
  const squares: ContestSquaresRepository = new PrismaSquaresRepository(client, locks);
  const sportEventContests: SportEventContestReader = new PrismaSportEventContestReader(client);
  const contestEntryReminderSends: ContestEntryReminderSendRepository = new PrismaContestEntryReminderSendRepository(client, locks, jobQueue);
  const contestEntries: ContestEntryRepository = new PrismaContestEntryRepository(client, { locks, expansions });
  const contestEntryPicks: ContestEntryPickRepository = new PrismaContestEntryPickRepository(client);
  const contestEntryPickWriter: ContestEntryPickWriter = new PrismaContestEntryPickWriter(client, locks, jobQueue);
  const contestEntryRoundMatchPredictions: ContestEntryRoundMatchPredictionRepository = new PrismaContestEntryRoundMatchPredictionRepository(client, jobQueue);
  return { contests, contestTypeDefinitions, contestConfigurations, contestSetups, setTemplates, contestEntries, contestEntryPicks, contestEntryPickWriter, contestEntryRoundMatchPredictions, finalContests, contestYears, cupContestRows, playerPickContests, seatPickVoids, contestDeletes, contestEntryStandings, contestEntrySlotStandings, standingsEmailPositions, contestResettles, squares, sportEventContests, contestEntryReminderSends };
}

/** What the sport catalog owner is handed besides its client. */
export interface SportCatalogOwnerDeps {
  /** The Season competition's, and the leagues', row locks. */
  readonly locks: RowLocks;
  /** The job queue owner's write of the jobs a slot's change starts. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** The provider data owner's write that closes the findings about a slot that has finished. */
  readonly findings: Pick<ProviderSyncFindingRepository, 'resolveOpenOfSlotFinish' | 'resolveOpenOfSeason' | 'resolveOpenOfLeagues'>;
  /** The admin overrides owner's write of what a feed's schedule or slot start does to the root admins' values it met. */
  readonly overrideSyncEffects: AdminOverrideSyncEffectWriter;
  /** The championship owner's year, which a new Season names. */
  readonly championshipYears: Pick<ChampionshipYearRepository, 'ensure'>;
}

/**
 * The sport catalog owner: the sports, the Seasons and their slots as a championship year, a cup and
 * a trophy ask about them (#3998), and each slot's definition, status and bracket seats, with a
 * Season competition's status and which leagues have what a Clutch Card reads (#3994). What an event
 * has played in a slot, a team's name and what a provider sends are their owners'.
 */
function buildSportCatalogOwner(client: ClientFor<'sportCatalog'>, deps: Omit<SportCatalogOwnerDeps, 'slotKinds'>) {
  const championshipSeasons: ChampionshipSeasonReader = new PrismaChampionshipSeasonReader(client, contestTypeDefinitions);
  const sports: SportRepository = new PrismaSportRepository(client);
  const slotDefinitions: SlotDefinitionReader = new PrismaSlotDefinitionReader(client);
  const slotStatuses: SlotStatusRepository = new PrismaSlotStatusRepository(client, deps);
  const seasonCompetitionStatuses: SeasonCompetitionStatusRepository = new PrismaSeasonCompetitionStatusRepository(client, deps.locks);
  const bracketSeats: BracketSeatRepository = new PrismaBracketSeatRepository(client, deps.jobQueue, slotKindDefinitions);
  const clutchCardLeagues: ClutchCardLeagueRepository = new PrismaClutchCardLeagueRepository(client, deps.locks);
  const sportLeagues: SportLeagueRepository = new PrismaSportLeagueRepository(client, deps);
  const sportLeagueSeasons: SportLeagueSeasonRepository = new PrismaSportLeagueSeasonRepository(client, { ...deps, slotKinds: slotKindDefinitions });
  const syncDueCatalog: SyncDueCatalogReader = new PrismaSyncDueCatalogReader(client);
  const remapCatalog: RemapCatalogRepository = new PrismaRemapCatalogRepository(client);
  const sportLeagueStructure: SportLeagueStructureReader = new PrismaSportLeagueStructureReader(client);
  const eventSeasons: EventSeasonReader = new PrismaEventSeasonReader(client);
  return { eventSeasons, scoringFamilyDefinitions, sportLeagueStructure, championshipSeasons, sports, sportLeagues, sportLeagueSeasons, slotDefinitions, slotKindDefinitions, slotStatuses, seasonCompetitionStatuses, bracketSeats, clutchCardLeagues, syncDueCatalog, remapCatalog };
}

/** What the caller hands every owner's builder. */
export type BuildOwnersDeps = Pick<LeaguesOwnerDeps, 'leagueMembershipCache'> & {
  /** The system tuning values, each owner's builder handing its adapters the ones they need. */
  readonly tuning: SystemTuning;
};

/**
 * Builds every owner once, in dependency order: an owner is given the already-built owners (or,
 * until they have a builder, their named reads and writes) it asks, so two owners cannot need
 * each other.
 */
export function buildOwners(fullClient: AppDatabase, { leagueMembershipCache, tuning }: BuildOwnersDeps) {
  const repositoryClient: RepositoryClient = fullClient;
  // The two that run raw locking statements, which only they may (#3154).
  const locks = new RowLocks(fullClient);
  const claims = new DueRowClaims(fullClient);
  const adminOverrides = buildAdminOverridesOwner(clientFor<'adminOverrides'>(repositoryClient), locks);
  const jobQueue = buildJobQueueOwner(clientFor<'jobQueue'>(repositoryClient), claims, tuning);
  const participants = buildParticipantsOwner(clientFor<'participants'>(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs, overrideSyncEffects: adminOverrides.syncEffects });
  const championship = buildChampionshipOwner(clientFor<'championship'>(repositoryClient), { jobQueue: jobQueue.backgroundJobs });
  const cups = buildCupsOwner(clientFor<'cups'>(repositoryClient), locks);
  const billing = buildBillingOwner(clientFor<'billing'>(repositoryClient), locks);
  const users = buildUsersOwner(clientFor<'users'>(repositoryClient), locks);
  const auth = buildAuthOwner(clientFor<'auth'>(repositoryClient));
  const leagues = buildLeaguesOwner(clientFor<'leagues'>(repositoryClient), { locks, leagueMembershipCache, jobQueue: jobQueue.backgroundJobs });
  const squads = buildSquadsOwner(clientFor<'squads'>(repositoryClient), locks);
  const playerScores = buildPlayerScoresOwner(clientFor<'playerScores'>(repositoryClient));
  const profiles = buildProfilesOwner(clientFor<'profiles'>(repositoryClient));
  const eventPages = buildEventPagesOwner(clientFor<'eventPages'>(repositoryClient));
  const email = buildEmailOwner(clientFor<'email'>(repositoryClient), claims);
  const platform = buildPlatformOwner(clientFor<'platform'>(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs });
  // A provider's findings name their events, and the events owner closes findings: the names are read first.
  const { eventNames } = buildEventNamesOwner(clientFor<'events'>(repositoryClient));
  const ingestion = buildIngestionOwner(clientFor<'ingestion'>(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs, eventNames });
  const sportCatalog = buildSportCatalogOwner(clientFor<'sportCatalog'>(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs, findings: ingestion.providerSyncFindings, overrideSyncEffects: adminOverrides.syncEffects, championshipYears: championship.championshipYears });
  const contests = buildContestsOwner(contestsClientsOf(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs, expansions: billing.contestExpansions, seasons: sportCatalog.sportLeagueSeasons });
  // Last: an event is answered with its Season's, its providers', its participants' and its contests' facts.
  const events = buildEventsOwner(clientFor<'events'>(repositoryClient), {
    locks,
    jobQueue: jobQueue.backgroundJobs,
    overrideSyncEffects: adminOverrides.syncEffects,
    overrides: adminOverrides.adminOverrides,
    eventNames,
    findings: ingestion.providerSyncFindings,
    seasons: sportCatalog.eventSeasons,
    slotKinds: sportCatalog.slotKindDefinitions,
    slotPlacements: ingestion.providerDefinitionMappings,
    participantMappings: participants.participantProviderMappings,
    setTemplates: contests.setTemplates,
  });
  return { adminOverrides, events, participants, championship, cups, contests, sportCatalog, users, auth, leagues, squads, billing, playerScores, profiles, eventPages, email, platform, jobQueue, ingestion };
}

/**
 * What the composition root hands a module's factory or a route plugin: each owner's named readers
 * and writers (#3975). Nothing else of an adapter leaves the root.
 */
export type Owners = Readonly<ReturnType<typeof buildOwners>>;
