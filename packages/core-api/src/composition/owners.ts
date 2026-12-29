// Where each kind of data gets its one owner (#3975; rules/architecture-rules.md §5 *The service, layer by layer*).

import type {
  AdminOverrideRepository,
  AdminOverrideSyncEffectWriter,
  BackgroundJobRepository,
  ChampionshipProfileRepository,
  ClosedYearReader,
  CrownedCupReader,
  EmailMessageRepository,
  EmailOptOutRepository,
  EmailSuppressionRepository,
  EventNameReader,
  EventPageRepository,
  PlatformLockProfileRepository,
  PlatformPricingProfileRepository,
  PlatformRatingProfileRepository,
  PlatformRuntimeConfigRepository,
  PlatformScoringProfileRepository,
  PlatformTierProfileRepository,
  PointsProfileRepository,
  ProviderDefinitionMappingRepository,
  ProviderDocumentRepository,
  ProviderSettingsRepository,
  ProviderSyncFindingRepository,
  ProviderSyncRunRepository,
  ScopeLocks,
  Owner,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
  SportLeagueRosterRepository,
  WeekPollReader,
  WeekPollWriter,
} from '@poolmaster/shared/db';
import { DueRowClaims } from '../adapters/due-row-claims';
import { PrismaAdminOverrideRepository, PrismaAdminOverrideSyncEffectWriter } from '../adapters/prisma-admin-override-repository';
import { PrismaBackgroundJobRepository } from '../adapters/prisma-background-job-repository';
import { PrismaClosedYearReader } from '../adapters/prisma-closed-year-reader';
import { PrismaCrownedCupReader } from '../adapters/prisma-crowned-cup-reader';
import { PrismaEmailMessageRepository } from '../adapters/prisma-email-message-repository';
import { PrismaEmailOptOutRepository } from '../adapters/prisma-email-opt-out-repository';
import { PrismaEmailSuppressionRepository } from '../adapters/prisma-email-suppression-repository';
import { PrismaEventNameReader } from '../adapters/prisma-event-name-reader';
import { PrismaEventPageRepository } from '../adapters/prisma-event-page-repository';
import { PrismaPlatformLockProfileRepository } from '../adapters/prisma-platform-lock-profile-repository';
import { PrismaPlatformRatingProfileRepository } from '../adapters/prisma-platform-rating-profile-repository';
import { PrismaPlatformRuntimeConfigRepository } from '../adapters/prisma-platform-runtime-config-repository';
import { PrismaPlatformScoringProfileRepository } from '../adapters/prisma-platform-scoring-profile-repository';
import { PrismaChampionshipProfileRepository, PrismaPointsProfileRepository } from '../adapters/prisma-points-profile-repositories';
import { PrismaPlatformPricingProfileRepository, PrismaPlatformTierProfileRepository } from '../adapters/prisma-profile-repositories';
import { PrismaProviderDefinitionMappingRepository } from '../adapters/prisma-provider-definition-mapping-repository';
import { PrismaProviderDocumentRepository } from '../adapters/prisma-provider-document-repository';
import { PrismaProviderSettingsRepository } from '../adapters/prisma-provider-settings-repository';
import { PrismaProviderSyncFindingRepository, type ProviderSyncFindingRepositoryDeps } from '../adapters/prisma-provider-sync-finding-repository';
import { PrismaProviderSyncRunRepository } from '../adapters/prisma-provider-sync-run-repository';
import { PrismaScopeLocks } from '../adapters/prisma-scope-locks';
import { PrismaSportLeagueParticipantProviderMappingRepository } from '../adapters/prisma-sport-league-participant-provider-mapping-repository';
import { PrismaSportLeagueParticipantRepository, type ParticipantWriterDeps } from '../adapters/prisma-sport-league-participant-repository';
import { PrismaSportLeagueRosterRepository } from '../adapters/prisma-sport-league-roster-repository';
import { PrismaWeekPollReader } from '../adapters/prisma-week-poll-reader';
import { PrismaWeekPollWriter } from '../adapters/prisma-week-poll-writer';
import { RowLocks } from '../adapters/row-locks';
import type { RepositoryClient } from '../core/repository-client';
import type { AppDatabase } from '../core/unit-of-work';
import type { ClientFor } from './model-owners';

/** What the events owner is handed of other owners: their named writes its own writers call. */
export interface EventsOwnerDeps {
  /** The admin overrides owner's write of what a feed's poll does to the root admins' poll fills it met. */
  readonly overrideSyncEffects: AdminOverrideSyncEffectWriter;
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
 * So far it holds the week's stored poll and the names of events other owners' rows are about.
 * Every other events table moves here by its own ticket (#3975), each move taking its keys off the
 * flat `Adapters` type.
 */
function buildEventsOwner(client: ClientFor<'events'>, deps: EventsOwnerDeps) {
  const weekPolls: WeekPollReader = new PrismaWeekPollReader(client);
  const weekPollWriter: WeekPollWriter = new PrismaWeekPollWriter(client, deps.overrideSyncEffects);
  const eventNames: EventNameReader = new PrismaEventNameReader(client);
  return { weekPolls, weekPollWriter, eventNames };
}

/**
 * The profiles owner: the platform's tier, pricing, points, championship, lock, rating and scoring
 * profiles. A row that names a profile is its own owner's, so how many leagues or event slots name
 * one is asked of the sport catalog and the events.
 */
function buildProfilesOwner(client: ClientFor<'profiles'>) {
  const platformTierProfiles: PlatformTierProfileRepository = new PrismaPlatformTierProfileRepository(client);
  const platformPricingProfiles: PlatformPricingProfileRepository = new PrismaPlatformPricingProfileRepository(client);
  const platformScoringProfiles: PlatformScoringProfileRepository = new PrismaPlatformScoringProfileRepository(client);
  const platformRatingProfiles: PlatformRatingProfileRepository = new PrismaPlatformRatingProfileRepository(client);
  const platformLockProfiles: PlatformLockProfileRepository = new PrismaPlatformLockProfileRepository(client);
  const pointsProfiles: PointsProfileRepository = new PrismaPointsProfileRepository(client);
  const championshipProfiles: ChampionshipProfileRepository = new PrismaChampionshipProfileRepository(client);
  return { platformTierProfiles, platformPricingProfiles, platformScoringProfiles, platformRatingProfiles, platformLockProfiles, pointsProfiles, championshipProfiles };
}

/**
 * The event pages owner: the public pages' own rows and their offers'. `EventPageReader` joins
 * them to the leagues and contest setups they name.
 */
function buildEventPagesOwner(client: ClientFor<'eventPages'>) {
  const eventPages: EventPageRepository = new PrismaEventPageRepository(client);
  return { eventPages };
}

/** The email owner: each system email with what it was about, and who is not emailed. */
function buildEmailOwner(client: ClientFor<'email'>, claims: DueRowClaims) {
  const emailMessages: EmailMessageRepository = new PrismaEmailMessageRepository(client, claims);
  const emailOptOuts: EmailOptOutRepository = new PrismaEmailOptOutRepository(client);
  const emailSuppressions: EmailSuppressionRepository = new PrismaEmailSuppressionRepository(client);
  return { emailMessages, emailOptOuts, emailSuppressions };
}

/**
 * The job queue owner: the queued jobs the runner claims. Another owner's writer is handed
 * `enqueueAll` alone, which queues a job in the unit of work of the change that caused it.
 */
function buildJobQueueOwner(client: ClientFor<'jobQueue'>, claims: DueRowClaims) {
  const backgroundJobs: BackgroundJobRepository = new PrismaBackgroundJobRepository(client, claims);
  return { backgroundJobs };
}

/**
 * The provider data owner: the providers and their leagues, the documents loaded for them, the
 * mapping of a league's definitions to a provider's values, the sync runs and their findings. What
 * a document or a mapping names of a league is asked of the sport catalog, the participants and
 * the events.
 */
function buildIngestionOwner(client: ClientFor<'ingestion'>, deps: ProviderSyncFindingRepositoryDeps) {
  const providerSettings: ProviderSettingsRepository = new PrismaProviderSettingsRepository(client);
  const providerDocuments: ProviderDocumentRepository = new PrismaProviderDocumentRepository(client, deps.jobQueue);
  const providerDefinitionMappings: ProviderDefinitionMappingRepository = new PrismaProviderDefinitionMappingRepository(client);
  const providerSyncRuns: ProviderSyncRunRepository = new PrismaProviderSyncRunRepository(client, deps.jobQueue);
  const providerSyncFindings: ProviderSyncFindingRepository = new PrismaProviderSyncFindingRepository(client, deps);
  return { providerSettings, providerDocuments, providerDefinitionMappings, providerSyncRuns, providerSyncFindings };
}

/**
 * The admin overrides owner: every value a root admin holds by hand, and the one write of what a
 * sync does to them, which each fact's owner is handed. It holds the ids of each override's place;
 * what a place is called is asked of the owner of its row (`AdminOverridePlaces`).
 */
function buildAdminOverridesOwner(client: ClientFor<'adminOverrides'>, scopeLocks: Pick<ScopeLocks, 'lock'>) {
  const adminOverrides: AdminOverrideRepository = new PrismaAdminOverrideRepository(client, scopeLocks);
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
  return { participants, participantProviderMappings, sportLeagueRosters };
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
 * The repository client as one owner's adapters hold it. This is the one cast of the owner hold
 * (#4020): `ClientFor` is derived from `RepositoryClient` by mapping, so it only takes abilities
 * away (other owners' delegates, and other owners' rows in a write's data) and names nothing the
 * real client lacks. TypeScript cannot see that by itself, because Prisma's write methods are
 * generic over their own argument types and a generic method is not assignable to one whose
 * arguments are narrowed by a second generic. No adapter and no owner builder casts.
 */
function clientFor<O extends Owner>(client: RepositoryClient): ClientFor<O> {
  return client as ClientFor<O>;
}

/**
 * The championship owner (#3971): so far, what a league's closed years saved. An open year's
 * finishes and the close itself wait for their own ticket (#3975).
 */
function buildChampionshipOwner(client: ClientFor<'championship'>) {
  const closedYears: ClosedYearReader = new PrismaClosedYearReader(client);
  return { closedYears };
}

/**
 * The cups owner (#3971): so far, what a league's crowned cups saved. An open cup's reads and the
 * crowning itself wait for their own ticket (#3975).
 */
function buildCupsOwner(client: ClientFor<'cups'>) {
  const crownedCups: CrownedCupReader = new PrismaCrownedCupReader(client);
  return { crownedCups };
}

/**
 * Builds every owner once, in dependency order: an owner is given the already-built owners (or,
 * until they have a builder, their named reads and writes) it asks, so two owners cannot need
 * each other.
 */
export function buildOwners(fullClient: AppDatabase) {
  const repositoryClient: RepositoryClient = fullClient;
  // The two that run raw locking statements, which only they may (#3154).
  const locks = new RowLocks(fullClient);
  const claims = new DueRowClaims(fullClient);
  // The scope locks are the row owners' until each has its named lock (#3993, #3994).
  const adminOverrides = buildAdminOverridesOwner(clientFor<'adminOverrides'>(repositoryClient), new PrismaScopeLocks(locks));
  const jobQueue = buildJobQueueOwner(clientFor<'jobQueue'>(repositoryClient), claims);
  const events = buildEventsOwner(clientFor<'events'>(repositoryClient), { overrideSyncEffects: adminOverrides.syncEffects });
  const participants = buildParticipantsOwner(clientFor<'participants'>(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs, overrideSyncEffects: adminOverrides.syncEffects });
  const championship = buildChampionshipOwner(clientFor<'championship'>(repositoryClient));
  const cups = buildCupsOwner(clientFor<'cups'>(repositoryClient));
  const profiles = buildProfilesOwner(clientFor<'profiles'>(repositoryClient));
  const eventPages = buildEventPagesOwner(clientFor<'eventPages'>(repositoryClient));
  const email = buildEmailOwner(clientFor<'email'>(repositoryClient), claims);
  const platform = buildPlatformOwner(clientFor<'platform'>(repositoryClient), { locks, jobQueue: jobQueue.backgroundJobs });
  const ingestion = buildIngestionOwner(clientFor<'ingestion'>(repositoryClient), { jobQueue: jobQueue.backgroundJobs, eventNames: events.eventNames });
  return { adminOverrides, events, participants, championship, cups, profiles, eventPages, email, platform, jobQueue, ingestion };
}

/**
 * What the composition root hands a module's factory or a route plugin of the data that has an
 * owner: each owner's named readers and writers. It grows by an owner (or a reader) per ticket as
 * the flat `Adapters` type shrinks, and replaces it when that type is empty (#3975).
 */
export type Owners = Readonly<ReturnType<typeof buildOwners>>;
