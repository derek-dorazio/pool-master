/**
 * One assembly function per service a test also builds by itself (#3004): each takes the adapters
 * and the service's collaborators, and is the only place that service's ports are picked from the
 * adapters. `composeApp` calls each with the app's own collaborators; a test calls the same
 * function with the doubles it needs, so a service's wiring is written once.
 *
 * `deps` is the service's own dependency type without the ports, so a new collaborator fails to
 * compile at every caller and a new port fails here alone.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../core/clock';
import type { Credential, SystemTuning } from '../core/config';
import type { Owners } from './owners';
import { LeagueDelete } from '../modules/leagues/league-delete';
import { AuthService } from '../modules/auth/auth-service';
import { PasswordChangedNotifier } from '../modules/auth/password-changed-notifier';
import { UserService } from '../modules/users/user-service';
import type { EmailService } from '../modules/email';
import { EntriesWithSquads } from '../modules/contest-entries';
import { ContestEntryPickService, GamePicks, RosterPicks } from '../modules/contest-entry-picks';
import { ParticipantService } from '../modules/participants/service';
import { ParticipantFactEntries } from '../modules/participants/participant-fact-entries';
import { AdminOverridePlaces } from '../modules/admin-overrides/admin-override-places';
import { AdminOverrideEntries } from '../modules/admin-overrides/admin-entry';
import type { DomainEvents } from '../modules/domain-events';
import { EventResults } from '../modules/events/event-derivations';
import { LockTimeService, type LockTimeServiceDeps } from '../modules/events/lock-time-service';
import { EventPageReader } from '../modules/event-pages/event-page-reader';
import { LeaguePollSizes } from '../modules/sport-catalog/league-poll-sizes';
import { SportLeaguePageService, type SportLeaguePageServiceDeps } from '../modules/sport-catalog/sport-league-page';
import { SeasonSlotGamesService, type SeasonSlotGamesServiceDeps } from '../modules/events/season-slot-games-service';
import { UnplacedGamesRead, type UnplacedGamesReadDeps } from '../modules/events/unplaced-games-read';
import { SeasonSlotWindowService, type SeasonSlotWindowServiceDeps } from '../modules/events/season-slot-window-service';
import { EventSyncJobs, type EventSyncJobsDependencies } from '../modules/ingestion/event-sync-jobs';
import { ProviderSyncRunLedger } from '../modules/ingestion/persistence/provider-sync-run-ledger';
import { ProviderDocumentService } from '../modules/ingestion/provider-document-service';
import { ProviderDocumentScopes } from '../modules/ingestion/provider-document-scope';
import { ProviderSettingsService, type ProviderSettingsServiceDeps } from '../modules/ingestion/provider-settings-service';
import { BackgroundJobQueue } from '../modules/background-jobs';
import type { JobStartedOffSchedule } from '../modules/background-jobs/background-job-queue';
import { SportEventTierService, type SportEventTierServiceDeps } from '../modules/events/sport-event-tier-service';
import { OverrideFindings } from '../modules/ingestion/findings/override-findings';
import { PredictionService, type PredictionServiceDeps } from '../modules/selections/prediction-service';
import { SquaresService, type SquaresServiceDeps } from '../modules/selections/squares-service';
import { SelectionService, type SelectionServiceDeps } from '../modules/selections/service';
import { EntryPickChangeService, type EntryPickChangeServiceDeps } from '../modules/selections/entry-pick-change-service';
import { ClosedChampionshipReader, type ClosedChampionshipReaderDeps } from '../modules/championship/closed-championship-reader';
import { OpenChampionshipReader, type OpenChampionshipReaderDeps } from '../modules/championship/open-championship-reader';
import { FrozenPlaces } from '../modules/championship/frozen-places';
import { EventBracketSeatsReader } from '../modules/events/event-bracket-seats-reader';
import { SeasonSlotEventsReader } from '../modules/events/season-slot-events-reader';
import { ProviderRemapRows } from '../modules/ingestion/remap/provider-remap-rows';
import { SyncDueWorkReader } from '../modules/ingestion/sync-due-work-reader';
import { UpcomingStartsReader } from '../modules/ingestion/upcoming-starts-reader';
import { SportLeaguePageReader } from '../modules/sport-catalog/sport-league-page-reader';
import { SportLeagueOverviewReader } from '../modules/sport-catalog/sport-league-overview-reader';
import { SportLeagueSyncReader } from '../modules/sport-catalog/sport-league-sync-reader';
import { EventLocksReader } from '../modules/events/event-locks-reader';
import { FieldRatingsReader } from '../modules/events/field-ratings-reader';
import { RatingFactsReader } from '../modules/player-ratings/rating-facts-reader';
import { LockRuleReader } from '../modules/sport-catalog/lock-rule-reader';
import { SlotStartTargetsReader } from '../modules/events/slot-start-targets-reader';
import { PlayedSessionsReader } from '../modules/sport-catalog/played-sessions-reader';
import { SyncSlotsReader } from '../modules/events/sync-slots-reader';
import { SeasonSlotSeatsReader } from '../modules/events/season-slot-seats-reader';
import { ClutchCardOfferingReader } from '../modules/sport-catalog/clutch-card-offering-reader';
import { SettleSeasons } from '../modules/championship/settle-seasons';
import { TrophyContests } from '../modules/championship/trophy-contests';
import { ChampionshipService, type ChampionshipServiceDeps } from '../modules/championship/service';
import { CrownedCupHistory, type CrownedCupHistoryDeps } from '../modules/cups/crowned-cup-history';
import { OpenCupReader, type OpenCupReaderDeps } from '../modules/cups/open-cup-reader';
import { CupContests } from '../modules/cups/cup-contests';
import { CupService, type CupServiceDeps } from '../modules/cups/service';
import { ClosedHistoryReader, type ClosedHistoryReaderDeps } from '../modules/history/closed-history-reader';
import { OpenHistoryReader, type OpenHistoryReaderDeps } from '../modules/history/open-history-reader';
import { HistoryService, type HistoryServiceDeps } from '../modules/history/service';
import { SlotResettleService, type SlotResettleServiceDeps } from '../modules/events/slot-resettle-service';
import { SlotStatusService, type SlotStatusServiceDeps } from '../modules/events/slot-status-service';
import { AdminSlotStatusService, type AdminSlotStatusServiceDeps } from '../modules/events/admin-slot-status-service';
import { SeasonCompetitionStatusService, type SeasonCompetitionStatusServiceDeps } from '../modules/events/season-competition-status-service';
import { ProviderSyncFindingService, type ProviderSyncFindingServiceDeps } from '../modules/ingestion/findings/provider-sync-finding-service';
import { PasswordResetService, type PasswordResetServiceDeps } from '../modules/auth/password-reset-service';
import { EmailChangeUndoService, type EmailChangeUndoServiceDeps } from '../modules/auth/email-change-undo-service';
import { AdminOverrideOffers } from '../modules/admin-overrides/admin-override-offers';
import { EventSetSlotReader } from '../modules/events/event-set-slot-reader';
import { createAdminOverrideFactReads } from '../modules/events/admin-override-fact-access';
import { createEventGamesReader, createGameResultsReader } from '../modules/events/wiring';
import { storedFactReads } from '../modules/admin-overrides/admin-override-actions';
import { CompositeTotalsReader } from '../modules/player-scores/composite-totals-reader';
import { emailChangeUndoTuning, passwordResetTuning } from './request-limit-tuning';

export function buildSportEventTierService(adapters: ModulePorts, deps: Omit<SportEventTierServiceDeps, 'years' | 'sportEvents' | 'tiers' | 'setSlots' | 'valuations' | 'seasonTeams' | 'eventRows' | 'field' | 'eventGames' | 'participants' | 'ratings' | 'platformTierProfiles' | 'sportLeagues' | 'pricingProfileDefinitions' | 'overrides' | 'entries' | 'overrideFindings'>): SportEventTierService {
  return new SportEventTierService({
    ...deps,
    years: adapters.championshipYears,
    overrides: adapters.adminOverrides,
    entries: new AdminOverrideEntries({ overrides: adapters.adminOverrides, years: adapters.championshipYears }),
    overrideFindings: new OverrideFindings({ repository: adapters.providerSyncFindings, now: deps.now }),
    sportEvents: adapters.sportEvents,
    tiers: adapters.sportEventSlotTiers,
    setSlots: adapters.eventSetSlots,
    valuations: adapters.sportEventSlotParticipantValuations,
    seasonTeams: adapters.bracketSeats,
    eventRows: adapters.sportEvents,
    field: adapters.sportEventParticipants,
    eventGames: createEventGamesReader(adapters),
    participants: adapters.participants,
    ratings: adapters.fieldRatings,
    platformTierProfiles: adapters.platformTierProfiles,
    sportLeagues: adapters.sportLeagues,
    pricingProfileDefinitions: adapters.pricingProfileDefinitions,
  });
}

export function buildPredictionService(adapters: ModulePorts, deps: Omit<PredictionServiceDeps, 'contests' | 'configurations' | 'entries' | 'squads' | 'squadMemberships' | 'sportEvents' | 'field' | 'participants' | 'predictions' | 'contestTypeDefinitions' | 'gamePicks' | 'seats' | 'polls' | 'eventGames' | 'gameResults' | 'slotStandings' | 'eventResults' | 'eventRows'>): PredictionService {
  return new PredictionService({
    ...deps,
    // The pick voids' results step (#3113), and the event's lock they take first.
    eventResults: new EventResults({ domainEvents: deps.domainEvents, sportEvents: adapters.sportEvents }),
    eventRows: adapters.sportEvents,
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    sportEvents: adapters.sportEvents,
    eventGames: createEventGamesReader(adapters),
    gameResults: createGameResultsReader(adapters),
    slotStandings: adapters.contestEntrySlotStandings,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    predictions: adapters.contestEntryRoundMatchPredictions,
    contestTypeDefinitions: adapters.contestTypeDefinitions,
    gamePicks: adapters.gamePicks,
    seats: adapters.eventBracketSeats,
    polls: adapters.weekPolls,
  });
}

/** Deletes a league with everything it holds, each part by its own owner (#3997). */
export function buildLeagueDelete(ports: ModulePorts): LeagueDelete {
  return new LeagueDelete({ leagues: ports.leagues, squads: ports.squads, contests: ports.contestDeletes, closedYears: ports.leagueChampionshipYears, cups: ports.cups });
}

export function buildSquaresService(adapters: ModulePorts, deps: Omit<SquaresServiceDeps, 'contests' | 'configurations' | 'entries' | 'entriesWithSquads' | 'memberships' | 'squadMemberships' | 'gameResults' | 'field' | 'participants' | 'squares' | 'standings'>): SquaresService {
  return new SquaresService({
    ...deps,
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    entriesWithSquads: adapters.entriesWithSquads,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    gameResults: createGameResultsReader(adapters),
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    squares: adapters.squares,
    standings: adapters.contestEntryStandings,
  });
}

export function buildSelectionService(adapters: ModulePorts, deps: Omit<SelectionServiceDeps, 'contests' | 'configurations' | 'contestTypeDefinitions' | 'entries' | 'entriesWithSquads' | 'memberships' | 'squadMemberships' | 'squads' | 'field' | 'participants' | 'picks' | 'pickCounts' | 'sportEvents' | 'seasonTeams'>): SelectionService {
  return new SelectionService({
    ...deps,
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    contestTypeDefinitions: adapters.contestTypeDefinitions,
    entries: adapters.contestEntries,
    entriesWithSquads: adapters.entriesWithSquads,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    squads: adapters.squads,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    picks: adapters.rosterPicks,
    pickCounts: adapters.contestEntryPicks,
    sportEvents: adapters.sportEvents,
    seasonTeams: adapters.bracketSeats,
  });
}

/** Saving one pick (#3973): its dependencies are the reads a pick change makes, and no more. */
export function buildEntryPickChangeService(adapters: ModulePorts, deps: Omit<EntryPickChangeServiceDeps, 'contests' | 'configurations' | 'entries' | 'squadMemberships' | 'sportEvents' | 'field' | 'picks'>): EntryPickChangeService {
  return new EntryPickChangeService({
    ...deps,
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    squadMemberships: adapters.squadMemberships,
    sportEvents: adapters.sportEvents,
    field: adapters.sportEventParticipants,
    picks: adapters.rosterPicks,
  });
}

/** What the open years are worked out from (`OpenChampionshipReader`), by the ports' own names. */
type OpenYearPorts = Omit<OpenChampionshipReaderDeps, 'finishes'> & { contestFinishes: OpenChampionshipReaderDeps['finishes'] };

/** What reading and writing a league's championship takes, whichever year it is (#863). */
type ChampionshipPorts = ClosedChampionshipReaderDeps & OpenYearPorts & Omit<ChampionshipServiceDeps, 'closed' | 'open' | 'finishes' | 'logger'> & { contestFinishes: ChampionshipServiceDeps['finishes'] };

/** A league's championship, read by one reader for its closed years and another for its open ones (#4016). */
export function buildChampionshipService(ports: ChampionshipPorts, deps: Pick<ChampionshipServiceDeps, 'logger'>): ChampionshipService {
  return new ChampionshipService({
    ...deps,
    closed: new ClosedChampionshipReader({ closedYears: ports.closedYears }),
    open: buildOpenChampionshipReader(ports),
    finishes: ports.contestFinishes,
    finalContests: ports.finalContests,
    cupContests: ports.cupContests,
    leagues: ports.leagues,
    squads: ports.squads,
    pointsProfiles: ports.pointsProfiles,
    championshipProfiles: ports.championshipProfiles,
  });
}

function buildOpenChampionshipReader(ports: OpenYearPorts): OpenChampionshipReader {
  return new OpenChampionshipReader({
    finishes: ports.contestFinishes,
    finalContests: ports.finalContests,
    contestYears: ports.contestYears,
    cupContests: ports.cupContests,
    pointsProfiles: ports.pointsProfiles,
    championshipProfiles: ports.championshipProfiles,
  });
}

/** What reading and making a league's cups takes, open or crowned (#841). */
type CupPorts = Pick<CrownedCupHistoryDeps, 'crownedCups'> & Pick<OpenCupReaderDeps, 'cups' | 'leagues' | 'pointsProfiles'> & Pick<CupServiceDeps, 'cups' | 'squads'> & {
  cupContests: OpenCupReaderDeps['contests'] & CupServiceDeps['contests'];
  contestFinishes: OpenCupReaderDeps['finishes'];
  championshipSeasons: OpenCupReaderDeps['seasons'];
  championshipEvents: OpenCupReaderDeps['events'];
};

/** A league's cups, read by one reader once crowned and another while open (#4016). */
export function buildCupService(ports: CupPorts, deps: Pick<OpenCupReaderDeps, 'liveContests' | 'now'> & Pick<CupServiceDeps, 'logger'>): CupService {
  return new CupService({
    logger: deps.logger,
    crowned: new CrownedCupHistory({ crownedCups: ports.crownedCups, now: deps.now }),
    open: new OpenCupReader({
      cups: ports.cups,
      contests: ports.cupContests,
      finishes: ports.contestFinishes,
      seasons: ports.championshipSeasons,
      events: ports.championshipEvents,
      leagues: ports.leagues,
      pointsProfiles: ports.pointsProfiles,
      liveContests: deps.liveContests,
      now: deps.now,
    }),
    cups: ports.cups,
    contests: ports.cupContests,
    squads: ports.squads,
  });
}

/** What reading a league's history takes, whichever year it is (#837). */
type HistoryPorts = ClosedHistoryReaderDeps & OpenYearPorts & Pick<HistoryServiceDeps, 'leagues' | 'squads'> & {
  contestFinishes: OpenHistoryReaderDeps['finishes'];
  finalContests: OpenHistoryReaderDeps['contests'];
  championshipSeasons: OpenHistoryReaderDeps['seasons'];
  trophyContests: OpenHistoryReaderDeps['trophies'];
};

/** A league's history, read by one reader for its closed years and another for its open ones (#4016). */
export function buildHistoryService(ports: HistoryPorts, deps: Pick<HistoryServiceDeps, 'championship' | 'cups' | 'now' | 'logger'>): HistoryService {
  return new HistoryService({
    ...deps,
    closed: new ClosedHistoryReader({ closedYears: ports.closedYears }),
    open: new OpenHistoryReader({
      contests: ports.finalContests,
      finishes: ports.contestFinishes,
      seasons: ports.championshipSeasons,
      trophies: ports.trophyContests,
      leagues: ports.leagues,
      championship: buildOpenChampionshipReader(ports),
    }),
    squads: ports.squads,
    leagues: ports.leagues,
  });
}

export function buildSlotResettleService(adapters: ModulePorts, deps: Omit<SlotResettleServiceDeps, 'slots' | 'slotPlays' | 'resettles' | 'contestTypeDefinitions' | 'leagues' | 'queued' | 'sportEvents' | 'years'>): SlotResettleService {
  return new SlotResettleService({
    ...deps,
    slots: adapters.slotStatuses,
    slotPlays: adapters.slotPlays,
    resettles: adapters.contestResettles,
    contestTypeDefinitions: adapters.contestTypeDefinitions,
    leagues: adapters.leagues,
    years: adapters.championshipYears,
    queued: adapters.backgroundJobs,
    sportEvents: adapters.sportEvents,
  });
}

export function buildSlotStatusService(adapters: ModulePorts, deps: Omit<SlotStatusServiceDeps, 'slots' | 'slotPlays' | 'sportEvents'>): SlotStatusService {
  return new SlotStatusService({
    ...deps,
    slotPlays: adapters.slotPlays,
    slots: adapters.slotStatuses,
    sportEvents: adapters.sportEvents,
  });
}

export function buildAdminSlotStatusService(adapters: ModulePorts, deps: Omit<AdminSlotStatusServiceDeps, 'years' | 'slots' | 'slotPlays' | 'slotPlayWriter' | 'sportEvents' | 'contests' | 'eventRows'>): AdminSlotStatusService {
  return new AdminSlotStatusService({
    ...deps,
    slotPlays: adapters.slotPlays,
    slotPlayWriter: adapters.slotPlayWriter,
    years: adapters.championshipYears,
    eventRows: adapters.sportEvents,
    slots: adapters.slotStatuses,
    sportEvents: adapters.sportEvents,
    contests: adapters.contests,
  });
}

export function buildSeasonCompetitionStatusService(adapters: ModulePorts, deps: Omit<SeasonCompetitionStatusServiceDeps, 'statuses' | 'slotPlays'>): SeasonCompetitionStatusService {
  return new SeasonCompetitionStatusService({
    ...deps,
    statuses: adapters.seasonCompetitionStatuses,
    slotPlays: adapters.slotPlays,
  });
}

export function buildProviderSyncFindingService(adapters: ModulePorts, deps: Omit<ProviderSyncFindingServiceDeps, 'repository' | 'kindDefinitions' | 'actionDefinitions' | 'slotDefinitions' | 'slotNamePatterns' | 'queuedJobs' | 'slotRevisions'>): ProviderSyncFindingService {
  return new ProviderSyncFindingService({
    ...deps,
    repository: adapters.providerSyncFindings,
    kindDefinitions: adapters.syncFindingKindDefinitions,
    actionDefinitions: adapters.syncFindingActionDefinitions,
    queuedJobs: adapters.backgroundJobs,
    slotRevisions: adapters.slotStatuses,
    slotDefinitions: adapters.slotDefinitions,
    slotNamePatterns: adapters.providerDefinitionMappings,
  });
}

function buildPasswordResetService(adapters: ModulePorts, deps: Omit<PasswordResetServiceDeps, 'users' | 'userCredentials' | 'passwordResetTokens' | 'refreshTokens' | 'emailTemplateDefinitions'>): PasswordResetService {
  return new PasswordResetService({
    ...deps,
    emailTemplateDefinitions: adapters.emailTemplateDefinitions,
    users: adapters.users,
    userCredentials: adapters.userCredentials,
    passwordResetTokens: adapters.passwordResetTokens,
    refreshTokens: adapters.refreshTokens,
  });
}

function buildEmailChangeUndoService(adapters: ModulePorts, deps: Omit<EmailChangeUndoServiceDeps, 'users' | 'userCredentials' | 'emailChangeUndoTokens' | 'passwordResetTokens' | 'refreshTokens' | 'emailTemplateDefinitions'>): EmailChangeUndoService {
  return new EmailChangeUndoService({
    ...deps,
    emailTemplateDefinitions: adapters.emailTemplateDefinitions,
    users: adapters.users,
    userCredentials: adapters.userCredentials,
    emailChangeUndoTokens: adapters.emailChangeUndoTokens,
    passwordResetTokens: adapters.passwordResetTokens,
    refreshTokens: adapters.refreshTokens,
  });
}

/** The account services: sign-in and sessions, password reset, the email change undo, and the user service over the three. */
export function buildAccountServices(adapters: ModulePorts, deps: {
  now: Clock;
  /** The clock an email change's undo link is judged by. */
  undoNow: Clock;
  email: EmailService;
  appBaseUrl: string;
  jwtSecret: Credential;
  tuning: SystemTuning;
  logger?: FastifyBaseLogger;
}): { authService: AuthService; passwordResetService: PasswordResetService; emailChangeUndoService: EmailChangeUndoService; userService: UserService } {
  const { now, email, appBaseUrl, logger } = deps;
  const authService = new AuthService(adapters.users, adapters.refreshTokens, adapters.userCredentials, now, deps.jwtSecret, deps.tuning.session, deps.tuning.security.passwordHashCost, logger);
  const passwordResetService = buildPasswordResetService(adapters, { now, email, appBaseUrl, logger, ...passwordResetTuning(deps.tuning) });
  const emailChangeUndoService = buildEmailChangeUndoService(adapters, { now: deps.undoNow, email, appBaseUrl, logger, ...emailChangeUndoTuning(deps.tuning) });
  const userService = new UserService(
    adapters.users,
    adapters.userCredentials,
    adapters.refreshTokens,
    adapters.passwordResetTokens,
    new PasswordChangedNotifier(adapters.users, email, appBaseUrl, logger),
    emailChangeUndoService,
    passwordResetService,
    now,
    { leagueMemberships: adapters.leagueMemberships, squadMemberships: adapters.squadMemberships, squads: adapters.squads },
    deps.tuning.security.passwordHashCost,
    logger,
  );
  return { authService, passwordResetService, emailChangeUndoService, userService };
}

export function buildParticipantService(adapters: ModulePorts, deps: { domainEvents: Pick<DomainEvents, 'collect'>; now: Clock; logger?: FastifyBaseLogger }): ParticipantService {
  return new ParticipantService({
    ...deps,
    participants: adapters.participants,
    mappings: adapters.participantProviderMappings,
    providers: adapters.providerSettings,
    fields: adapters.sportEventParticipants,
    adminOverrides: adapters.adminOverrides,
    factEntries: buildParticipantFactEntries(adapters, deps.domainEvents, deps.now),
  });
}

/** The one writer of a participant's own facts and a root admin's entry of them (#3285). */
export function buildParticipantFactEntries(adapters: ModulePorts, domainEvents: Pick<DomainEvents, 'collect'>, now: Clock): ParticipantFactEntries {
  return new ParticipantFactEntries({ participants: adapters.participants, mappings: adapters.participantProviderMappings, overrides: adapters.adminOverrides, entries: new AdminOverrideEntries({ overrides: adapters.adminOverrides, years: adapters.championshipYears }), domainEvents, now });
}

export function buildLockTimeService(adapters: ModulePorts, deps: Omit<LockTimeServiceDeps, 'years' | 'eventLocks' | 'slotPlayWriter' | 'seasons' | 'sportEvents' | 'schedule' | 'eventRows'>): LockTimeService {
  return new LockTimeService({ ...deps, years: adapters.championshipYears, eventLocks: adapters.eventLocks, slotPlayWriter: adapters.slotPlayWriter, seasons: adapters.sportLeagueSeasons, sportEvents: adapters.sportEvents, schedule: adapters.sportEvents, eventRows: adapters.sportEvents });
}

export function buildSportLeaguePageService(adapters: ModulePorts, deps: Omit<SportLeaguePageServiceDeps, 'reader' | 'documentDownloads' | 'eventContests'>): SportLeaguePageService {
  return new SportLeaguePageService({ ...deps, reader: adapters.sportLeaguePages, documentDownloads: buildProviderDocumentScopes(adapters), eventContests: adapters.sportEventContests });
}

/** Which provider document a sync asks for (#3283): the scope every download and the Syncs rows' offer of them resolve. */
export function buildProviderDocumentScopes(adapters: ModulePorts): ProviderDocumentScopes {
  return new ProviderDocumentScopes({ sportLeagues: adapters.sportLeagueSyncs, seasons: adapters.sportLeagueSeasons, sportEvents: adapters.sportEvents, documents: adapters.providerDocuments });
}

/** Which actions a root admin override offers now (#3349): the one rule the override's read and the Findings rows share. */
/**
 * Which actions a root admin override offers now (#3349): the one rule the override's read and the
 * Findings rows share, built from the repositories alone, so the findings service can take it.
 * Build it once in the composition root and hand the same one to both.
 */
export function buildAdminOverrideOffers(adapters: ModulePorts, now: Clock): AdminOverrideOffers {
  return new AdminOverrideOffers({
    actionDefinitions: adapters.syncFindingActionDefinitions,
    overrides: adapters.adminOverrides,
    facts: storedFactReads(createAdminOverrideFactReads({ eventGames: createEventGamesReader(adapters), gameResults: createGameResultsReader(adapters), slots: adapters.slotStatuses, contests: adapters.contests, fieldRows: adapters.sportEventParticipants, fieldGames: adapters.fieldGames, seasons: adapters.sportLeagueSeasons, participants: adapters.participants, valuations: adapters.sportEventSlotParticipantValuations, events: adapters.sportEvents, boxScores: adapters.gamePlayerStats, polls: adapters.weekPolls, rankedContests: adapters.contests, now })),
    years: adapters.frozenPlaces,
    startGames: adapters.upcomingStarts,
    slotTargets: adapters.slotStartTargets,
    now,
  });
}

export function buildSeasonSlotGamesService(adapters: ModulePorts, deps: Omit<SeasonSlotGamesServiceDeps, 'years' | 'seasons' | 'findings' | 'placements' | 'slotPlays' | 'participantMappings' | 'seasonTeams'>): SeasonSlotGamesService {
  return new SeasonSlotGamesService({
    ...deps,
    years: adapters.championshipYears,
    seasons: adapters.sportLeagueSeasons,
    placements: adapters.providerDefinitionMappings,
    slotPlays: adapters.slotPlays,
    participantMappings: adapters.participantProviderMappings,
    seasonTeams: adapters.bracketSeats,
    findings: adapters.providerSyncFindings,
  });
}

/** A root admin's read of an event's unplaced provider games (#3737). */
export function buildUnplacedGamesRead(adapters: ModulePorts, deps: Pick<UnplacedGamesReadDeps, 'registry' | 'providerGames'>): UnplacedGamesRead {
  return new UnplacedGamesRead({
    ...deps,
    sportEvents: adapters.sportEvents,
    mappings: adapters.participantProviderMappings,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
  });
}

export function buildSeasonSlotWindowService(adapters: ModulePorts, deps: Omit<SeasonSlotWindowServiceDeps, 'years' | 'seasons' | 'placements' | 'slotPlays'>): SeasonSlotWindowService {
  return new SeasonSlotWindowService({ ...deps, years: adapters.championshipYears, seasons: adapters.sportLeagueSeasons, placements: adapters.providerDefinitionMappings, slotPlays: adapters.slotPlays });
}

/** The ledger of provider sync runs; `findings` are the checks each run's outcome makes. */
export function buildProviderSyncRunLedger(adapters: ModulePorts, deps: { now: Clock; logger?: FastifyBaseLogger; findings?: ConstructorParameters<typeof ProviderSyncRunLedger>[4] }): ProviderSyncRunLedger {
  return new ProviderSyncRunLedger(adapters.providerSyncRuns, adapters.syncWriteDispositionDefinitions, deps.now, deps.logger, deps.findings);
}

export function buildEventSyncJobs(adapters: ModulePorts, deps: Omit<EventSyncJobsDependencies, 'sportEvents' | 'syncRuns'>): EventSyncJobs {
  return new EventSyncJobs({ ...deps, sportEvents: adapters.sportEvents, syncRuns: adapters.providerSyncRuns });
}

export function buildProviderSettingsService(adapters: ModulePorts, deps: Omit<ProviderSettingsServiceDeps, 'repository' | 'sports' | 'clutchCards'>): ProviderSettingsService {
  return new ProviderSettingsService({ ...deps, repository: adapters.providerSettings, sports: adapters.sports, clutchCards: adapters.clutchCardOfferings });
}

/** Loading a provider document (#3282). */
export function buildProviderDocumentService(adapters: ModulePorts, deps: Omit<ConstructorParameters<typeof ProviderDocumentService>[0], 'providers' | 'documents' | 'sportLeagues' | 'seasons' | 'sportEvents' | 'games'>): ProviderDocumentService {
  return new ProviderDocumentService({ ...deps, providers: adapters.providerSettings, documents: adapters.providerDocuments, sportLeagues: adapters.sportLeagues, seasons: adapters.sportLeagueSeasons, sportEvents: adapters.sportEvents, games: adapters.sportEventRoundMatchGames });
}

/** The one way to queue a background job, over the job table. */
export function buildBackgroundJobQueue<StartedAs extends JobStartedOffSchedule>(adapters: ModulePorts, deps: Omit<ConstructorParameters<typeof BackgroundJobQueue<StartedAs>>[0], 'jobs'>): BackgroundJobQueue<StartedAs> {
  return new BackgroundJobQueue<StartedAs>({ ...deps, jobs: adapters.backgroundJobs });
}

/** The one insert path for roster picks and draws. */
export function buildContestEntryPickService(adapters: ModulePorts, logger?: FastifyBaseLogger): ContestEntryPickService {
  return new ContestEntryPickService(adapters.contestEntryPickWriter, { rosterPicks: adapters.rosterPicks, seasonTeams: adapters.bracketSeats }, logger);
}

/**
 * How many teams a league's weekly poll ranks (#3975): the one reader of it, joined from the sport
 * catalog's answer (which provider league a league's events sync reads) and the providers'
 * (that league's poll size). Build it once in the composition root and hand the same one out.
 */
function buildLeaguePollSizes(owners: Owners): LeaguePollSizes {
  return new LeaguePollSizes({ sportLeagues: owners.sportCatalog.sportLeagues, seasons: owners.sportCatalog.sportLeagueSeasons, providers: owners.ingestion.providerSettings });
}

/** What a list of standing overrides names each one's place by (#3975): joined from the events', the sport catalog's and the participants' owners. */
function buildAdminOverridePlaces(owners: Owners): AdminOverridePlaces {
  return new AdminOverridePlaces({ events: owners.events.eventNames, seasons: owners.sportCatalog.sportLeagueSeasons, participants: owners.participants.participants, sportLeagues: owners.sportCatalog.sportLeagues });
}

/** The event pages as the public pages show them (#3975): joined from the pages', the sport catalog's and the contest setups' owners. */
function buildEventPageReader(owners: Owners): EventPageReader {
  return new EventPageReader({ pages: owners.eventPages.eventPages, sportLeagues: owners.sportCatalog.sportLeagues, templates: owners.contests.contestSetups });
}

/** Which contests a league's cups count (#3998): joined from the contests', the sport catalog's, the events' and the cups' owners. */
function buildCupContests(owners: Owners): CupContests {
  return new CupContests({ contests: owners.contests.cupContestRows, seasons: owners.sportCatalog.championshipSeasons, events: owners.events.championshipEvents, cups: owners.cups.cups });
}

/** A league's final contests with their perpetual trophies (#3998): joined from the contests', the sport catalog's, the events' and the championship's owners. */
function buildTrophyContests(owners: Owners): TrophyContests {
  return new TrophyContests({ contests: owners.contests.finalContests, seasons: owners.sportCatalog.championshipSeasons, events: owners.events.championshipEvents, finishes: owners.championship.contestFinishes });
}

/** Which provider each of a sport league's syncs reads (#3994): joined from the sport catalog's and the providers' owners. */
export function buildSportLeagueSyncs(owners: Owners): SportLeagueSyncReader {
  return new SportLeagueSyncReader({ sportLeagues: owners.sportCatalog.sportLeagues, providers: owners.ingestion.providerSettings });
}

/** Which leagues offer a Clutch Card and who plays one now (#3994): joined from the sport catalog's, the providers' and the contests' owners. */
function buildClutchCardOfferings(owners: Owners): ClutchCardOfferingReader {
  return new ClutchCardOfferingReader({ leagues: owners.sportCatalog.clutchCardLeagues, providers: owners.ingestion.providerSettings, contests: owners.contests.playerPickContests, seasons: owners.sportCatalog.championshipSeasons });
}

/** What an event's bracket is built from (#3994): joined from the events' and the sport catalog's owners. */
function buildEventBracketSeats(owners: Owners): EventBracketSeatsReader {
  return new EventBracketSeatsReader({ slotPlays: owners.events.slotPlays, bracketSeats: owners.sportCatalog.bracketSeats });
}

/** Entries' game picks with what they are of (#3995): joined from the contests' and the events' owners. */
function buildGamePicks(owners: Owners): GamePicks {
  return new GamePicks({ picks: owners.contests.contestEntryRoundMatchPredictions, play: owners.events.pickedPlays });
}

/** Entries with their teams' names (#3995): joined from the contests' and the squads' owners. */
function buildEntriesWithSquads(owners: Owners): EntriesWithSquads {
  return new EntriesWithSquads({ entries: owners.contests.contestEntries, squads: owners.squads.squads });
}

/** Entries' roster picks with who each is (#3995): joined from the contests', the events', the sport catalog's and the participants' owners. */
function buildRosterPicks(owners: Owners): RosterPicks {
  return new RosterPicks({ picks: owners.contests.contestEntryPicks, play: owners.events.pickedPlays, seasonTeams: owners.sportCatalog.bracketSeats, participants: owners.participants.participants });
}

/** Which of an event's slots hold a tier set (#3993): joined from the events', the sport catalog's, the contests' and the profiles' owners. */
function buildEventSetSlots(owners: Owners): EventSetSlotReader {
  return new EventSetSlotReader({ slots: owners.events.sportEventSlotTiers, seasons: owners.sportCatalog.sportLeagueSeasons, templates: owners.contests.setTemplates, tierProfiles: owners.profiles.platformTierProfiles });
}

/** Season slots with the event on each (#3994): joined from the sport catalog's and the events' owners. */
function buildSeasonSlotEvents(owners: Owners): SeasonSlotEventsReader {
  return new SeasonSlotEventsReader({ seasons: owners.sportCatalog.sportLeagueSeasons, slotPlays: owners.events.slotPlays });
}

/** A Season's slots as its events sync places games in them (#3994): joined from the sport catalog's, the events', the providers', the participants' and the contests' owners. */
function buildSyncSlots(owners: Owners): SyncSlotsReader {
  return new SyncSlotsReader({
    seasons: owners.sportCatalog.sportLeagueSeasons,
    slotPlays: owners.events.slotPlays,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    participantMappings: owners.participants.participantProviderMappings,
    templates: owners.contests.contestSetups,
  });
}

/** The posted starts a root admin watches (#3994): joined from the owners of each part. */
function buildUpcomingStarts(owners: Owners): UpcomingStartsReader {
  return new UpcomingStartsReader({
    findings: owners.ingestion.providerSyncFindings,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    sportLeagues: owners.sportCatalog.sportLeagues,
    seasons: owners.sportCatalog.sportLeagueSeasons,
    games: owners.events.startWatchGames,
    eventNames: owners.events.eventNames,
    participants: owners.participants.participants,
    contests: owners.contests.sportEventContests,
  });
}

/** What the sync tick, the findings check and the rating backfill find due (#3994): each owner's own rows. */
function buildSyncDueWork(owners: Owners): SyncDueWorkReader {
  return new SyncDueWorkReader({
    catalog: owners.sportCatalog.syncDueCatalog,
    events: owners.events.syncDueEvents,
    slotPlays: owners.events.slotPlays,
    contests: owners.contests.sportEventContests,
    templates: owners.contests.contestSetups,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    syncRuns: owners.ingestion.providerSyncRuns,
    providers: owners.ingestion.providerSettings,
  });
}

/** The provider-keyed rows a league's change of provider reads and writes (#3994): each owner's own. */
function buildProviderRemap(owners: Owners): ProviderRemapRows {
  return new ProviderRemapRows({
    catalog: owners.sportCatalog.remapCatalog,
    sportLeagues: owners.sportCatalog.sportLeagues,
    seasons: owners.sportCatalog.sportLeagueSeasons,
    events: owners.events.remapEvents,
    participants: owners.participants.remapParticipants,
    participantMappings: owners.participants.participantProviderMappings,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    providers: owners.ingestion.providerSettings,
    overrides: owners.adminOverrides.adminOverrides,
    jobs: owners.jobQueue.backgroundJobs,
  });
}

/** What every sport league's overview is computed from (#3994): joined from the sport catalog's, the events', the providers' and the contests' owners. */
function buildSportLeagueOverviews(owners: Owners): SportLeagueOverviewReader {
  return new SportLeagueOverviewReader({
    sportLeagues: owners.sportCatalog.sportLeagues,
    sportLeagueSyncs: buildSportLeagueSyncs(owners),
    seasons: owners.sportCatalog.sportLeagueSeasons,
    slotPlays: owners.events.slotPlays,
    sportEvents: owners.events.sportEvents,
    findings: owners.ingestion.providerSyncFindings,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    templates: owners.contests.contestSetups,
  });
}

/** What the root admin's League and Event pages are computed from (#3994): joined from the owners of each part. */
function buildSportLeaguePages(owners: Owners): SportLeaguePageReader {
  return new SportLeaguePageReader({
    sportLeagues: owners.sportCatalog.sportLeagues,
    structure: owners.sportCatalog.sportLeagueStructure,
    seasons: owners.sportCatalog.sportLeagueSeasons,
    events: owners.events.sportLeagueEvents,
    field: owners.events.sportEventParticipants,
    sportEvents: owners.events.sportEvents,
    slotPlays: owners.events.slotPlays,
    participants: owners.participants.participants,
    participantMappings: owners.participants.participantProviderMappings,
    rosters: owners.participants.sportLeagueRosters,
    providers: owners.ingestion.providerSettings,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    syncRuns: owners.ingestion.providerSyncRuns,
    tierProfiles: owners.profiles.platformTierProfiles,
    templates: owners.contests.contestSetups,
    eventPages: buildEventPageReader(owners),
    years: owners.sportCatalog.championshipSeasons,
  });
}

/** What a sport league's players are rated by (#3994): joined from the owners of each part. */
function buildRatingFacts(owners: Owners): RatingFactsReader {
  return new RatingFactsReader({
    sportLeagues: owners.sportCatalog.sportLeagues,
    leagueSyncs: buildSportLeagueSyncs(owners),
    seasons: owners.sportCatalog.sportLeagueSeasons,
    profiles: owners.profiles.platformRatingProfiles,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
    ratings: owners.participants.playerRatings,
    slotPlays: owners.events.slotPlays,
    stats: owners.events.gamePlayerStats,
    scores: owners.playerScores.gamePlayerScores,
  });
}

/** What a sport league's locks are worked out by (#3994): joined from the sport catalog's and the profiles' owners. */
function buildLockRules(owners: Owners): LockRuleReader {
  return new LockRuleReader({ sportLeagues: owners.sportCatalog.sportLeagues, lockProfiles: owners.profiles.platformLockProfiles });
}

/** What the events' locks are worked out from (#3994): joined from the events' and the sport catalog's owners, with the league's rule. */
function buildEventLocks(owners: Owners): EventLocksReader {
  return new EventLocksReader({ slotPlays: owners.events.slotPlays, seasons: owners.sportCatalog.sportLeagueSeasons, lockProfiles: owners.profiles.platformLockProfiles });
}

/** Season slots as a root admin's start entry reads them (#3994): joined from the sport catalog's, the events' and the providers' owners. */
function buildSlotStartTargets(owners: Owners): SlotStartTargetsReader {
  return new SlotStartTargetsReader({ seasons: owners.sportCatalog.sportLeagueSeasons, slotPlays: owners.events.slotPlays });
}

/** Which sessions a league plays as Rounds (#3994): joined from the sport catalog's and the providers' owners. */
function buildPlayedSessions(owners: Owners): PlayedSessionsReader {
  return new PlayedSessionsReader({ seasons: owners.sportCatalog.sportLeagueSeasons, providers: owners.ingestion.providerSettings });
}

/** A Season slot's seats as a root admin sets them (#3994): joined from the sport catalog's, the events', the participants' and the providers' owners. */
function buildSeasonSlotSeats(owners: Owners): SeasonSlotSeatsReader {
  return new SeasonSlotSeatsReader({
    bracketSeats: owners.sportCatalog.bracketSeats,
    slotPlays: owners.events.slotPlays,
    participants: owners.participants.participants,
    participantMappings: owners.participants.participantProviderMappings,
    providerSettings: owners.ingestion.providerSettings,
    definitionMappings: owners.ingestion.providerDefinitionMappings,
  });
}

/**
 * What a module factory that reads its ports by name is handed (`createContestService(ports, ...)`):
 * every owner's named readers and writers (#3975), and beside them the readers that join several
 * owners' answers.
 */
export function modulePorts(owners: Owners) {
  return {
    ...owners.participants,
    ...owners.events,
    ...owners.championship,
    ...owners.cups,
    ...owners.contests,
    ...owners.sportCatalog,
    ...owners.users,
    ...owners.auth,
    ...owners.leagues,
    ...owners.squads,
    ...owners.billing,
    ...owners.playerScores,
    ...owners.profiles,
    ...owners.eventPages,
    // The sender's side of the outbox (`emailDelivery`) is not here: only the email sender is handed it.
    emailMessages: owners.email.emailMessages,
    emailOptOuts: owners.email.emailOptOuts,
    emailSuppressions: owners.email.emailSuppressions,
    emailTemplateDefinitions: owners.email.emailTemplateDefinitions,
    ...owners.platform,
    ...owners.jobQueue,
    ...owners.ingestion,
    // The owner's write of a sync's effects is not here: only a fact's own writer is handed it.
    adminOverrides: owners.adminOverrides.adminOverrides,
    adminOverridePlaces: buildAdminOverridePlaces(owners),
    leaguePollSizes: buildLeaguePollSizes(owners),
    eventPageReader: buildEventPageReader(owners),
    cupContests: buildCupContests(owners),
    trophyContests: buildTrophyContests(owners),
    clutchCardOfferings: buildClutchCardOfferings(owners),
    eventBracketSeats: buildEventBracketSeats(owners),
    entriesWithSquads: buildEntriesWithSquads(owners),
    gamePicks: buildGamePicks(owners),
    rosterPicks: buildRosterPicks(owners),
    eventSetSlots: buildEventSetSlots(owners),
    slotKindDefinitions: owners.sportCatalog.slotKindDefinitions,
    seasonSlotSeats: buildSeasonSlotSeats(owners),
    seasonSlotEvents: buildSeasonSlotEvents(owners),
    syncSlots: buildSyncSlots(owners),
    upcomingStarts: buildUpcomingStarts(owners),
    providerRemap: buildProviderRemap(owners),
    syncDueWork: buildSyncDueWork(owners),
    sportLeagueOverviews: buildSportLeagueOverviews(owners),
    sportLeaguePages: buildSportLeaguePages(owners),
    compositeTotals: new CompositeTotalsReader({ contests: owners.contests.playerPickContests, profiles: owners.profiles.platformScoringProfiles, scores: owners.playerScores.gamePlayerScores, stats: owners.events.gamePlayerStats }),
    ratingFacts: buildRatingFacts(owners),
    fieldRatings: new FieldRatingsReader({ sportEvents: owners.events.sportEvents, ratings: owners.participants.playerRatings }),
    lockRules: buildLockRules(owners),
    eventLocks: buildEventLocks(owners),
    sportLeagueSyncs: buildSportLeagueSyncs(owners),
    slotStartTargets: buildSlotStartTargets(owners),
    playedSessions: buildPlayedSessions(owners),
    settleSeasons: new SettleSeasons({ seasons: owners.sportCatalog.championshipSeasons, providers: owners.ingestion.providerSettings }),
    frozenPlaces: new FrozenPlaces({ seasons: owners.sportCatalog.championshipSeasons, events: owners.events.championshipEvents }),
  };
}

/** `modulePorts`' answer: what an assembly function above that reads both kinds of port is handed. */
export type ModulePorts = Readonly<ReturnType<typeof modulePorts>>;

