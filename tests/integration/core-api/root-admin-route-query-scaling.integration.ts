/**
 * #1248 — the root admin's list reads cost the same SQL statements for 2 rows as for 20: the
 * participant catalog, a participant's provider mappings, a settings group's history, the sync
 * runs and one run's diagnostics, the sync findings (#1999), and a provider's event catalog.
 *
 * Some read a provider, so the case registers one whose participants and events it sets
 * per seed. `rules/testing-rules.md` §9B *Query Scaling Tests* says when a route needs one.
 */
import { allReadSlate } from '../../support/feed-rows';
import { createMatches } from '../../../packages/core-api/src/adapters/match-status';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { randomUUID } from 'crypto';
import { syncKindsRun } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-overview';
import {
  JobStartedAs,
  BackgroundJobType,
  JobErrorType,
  JobTrigger,
  MATCH_INITIAL_STATUS,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncRunStatus,
  Sport,
  SportLeagueSetupCheckKey,
  StartPrecision,
  PositionProviderCodeMeaning,
} from '@poolmaster/shared/domain';
import {
  IngestionScheduleConfigSchema,
  SportLeagueParticipantProviderMappingListResponseSchema,
  ProviderListResponseSchema,
  ProviderSyncFindingCountsResponseSchema,
  ProviderSyncFindingResponseSchema,
  ProviderSyncFindingSlotChoiceListResponseSchema,
  ProviderSyncRunDetailDtoSchema,
  ActivityListResponseSchema,
  CustomerLeagueListResponseSchema,
  CustomerUserListResponseSchema,
  SettingsChangeListSchema,
  SettingsGroupListSchema,
  SettingsGroupSchema,
  SportLeagueEventOverviewListResponseSchema,
  SportLeagueOverviewListResponseSchema,
  SportLeagueParticipantOverviewListResponseSchema,
  SportLeagueConferenceListResponseSchema,
  SportLeaguePositionListResponseSchema,
  SportLeagueSyncListResponseSchema,
  SyncableProviderLeagueListResponseSchema,
  SystemEmailListResponseSchema,
  SportLeagueStructureResponseSchema,
  SeasonSeedGroupListResponseSchema,
} from '@poolmaster/shared/dto';
import type {
  ProviderParticipant,
  ProviderSeasonEvents,
  SportDataProvider,
  SportEvent,
  SportEventDetail,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { BILLING_SETTINGS } from '../../../packages/core-api/src/modules/billing/billing-settings';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { SETTINGS_GROUPS } from '../../../packages/core-api/src/modules/platform/settings-groups';
import type { SettingsGroup } from '../../../packages/core-api/src/modules/platform/settings-group';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  getProviderRegistry,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationAdapters,
  asWriteRoute, integrationOwners } from '../helpers';
import { DAY, get, okBody } from '../list-route-seeds';
import { zActivityJobDetailResponse, zActivityJobItemListResponse, zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { failedJob, partlyFailedJob, succeededJob, systemJobRequests } from '../../support/failed-jobs';
import { rateLeaguePlayersRequest } from '../../../packages/core-api/src/modules/player-ratings/rate-league-players-job';
import { expectConstantQueries, expectFixedQueries } from '../query-scaling';
import { zSportLeagueSetupCheckListResponse } from '@poolmaster/contract/sdk/schemas';
import { testSlotIdIn, undatedSyncedSlotIdIn } from '../../support/test-slots';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_CODE, syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { nameSlotDefinitionFor } from '../../support/sync-slots';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId, mapEventToProvider, withCurrentSeason, createEventOnRoundSlots } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { createEventOnSlots, createSlottedEvent, createEventRounds } from '../../support/slotted-events';
import { ResettleOf, resettleSlotContestsJob } from '../../../packages/core-api/src/modules/events/slot-resettle-job-requests';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { syncFindingsIn } from '../../support/findings-rows';

// No mocks. The providers below are the test's own catalogs, registered on the shared app.

/** A provider whose participants and events are whatever the current seed set. */
class ScalingProvider implements SportDataProvider {
  participants: ProviderParticipant[] = [];
  events: SportEvent[] = [];

  constructor(readonly providerCode: ProviderCode, readonly providerName: string) {}

  hasReaderFor(): boolean {
    return true;
  }

  async getUpcomingEvents(): Promise<ProviderSeasonEvents> {
    return allReadSlate(this.events);
  }

  async getEventDetails(): Promise<SportEventDetail | null> {
    return null;
  }

  async getLiveScores(eventId: string): Promise<ProviderLiveScores> {
    return { category: 'GOLF', notStartedExternalIds: [], failedRows: [], externalEventId: eventId, rounds: [] };
  }
}

// BALLDONTLIE's id, so the leagues synced from its seeded Provider row read as this provider's (#1997).
const provider = new ScalingProvider(SYNCED_PROVIDER_CODE, 'BALLDONTLIE');
/** A second provider, so the provider list shows two and a read per provider would show. */
const tennisProvider = new ScalingProvider('SCALING_FEED' as ProviderCode, 'Scaling Tennis Provider');

beforeAll(async () => {
  await setupIntegrationTests();
  getProviderRegistry().register(provider);
  getProviderRegistry().register(tennisProvider);
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

async function golf() {
  return getPrisma().sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
}

/** A root admin, and one golfer bound to `mappings` provider identities, each from a provider of its own. */
async function seedProviderMappings(mappings: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const participant = await prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Mapped Golfer ${suffix}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
  });
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: Array.from({ length: mappings }, (_, index) => ({
      participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: `golfer-${suffix}-${String(index)}`,
    })),
  });
  return { participant, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A root admin, and `mappings` golfers of one sport league each bound to one BALLDONTLIE feed id. */
async function seedSportLeagueProviderMappings(mappings: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const providerId = BALLDONTLIE_TEST_PROVIDER_ID;
  const suffix = randomUUID().slice(0, 8);
  const sportLeagueId = await participantLeagueId(prisma, sport.id);
  for (let index = 0; index < mappings; index += 1) {
    await prisma.sportLeagueParticipant.create({
      data: {
        sportLeagueId, name: `${suffix} Golfer ${String(index)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE',
        providerMappings: { create: { sportLeagueId, providerId, participantType: 'INDIVIDUAL', externalId: `golfer-${suffix}-${String(index)}` } },
      },
    });
  }
  return { providerId, sportLeagueId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A root admin, and `changes` saved changes to the plan settings, each by an admin of their own.
 * The history shows the newest 20, so a second seed's changes are the ones the read returns.
 */
async function seedSettingsChanges(changes: number) {
  const prisma = getPrisma();
  const value = PLAN_SETTINGS.defaults('test');
  for (let index = 0; index < changes; index += 1) {
    const admin = await createTestUser({ isRootAdmin: true });
    await prisma.platformRuntimeConfigHistory.create({
      data: { configKey: PLAN_SETTINGS.key, previousJson: value, newJson: value, changedById: admin.user.id },
    });
  }
  return createTestUser({ isRootAdmin: true });
}

/**
 * A root admin, and a sport league with `jobs` background jobs on its Activity: half on the
 * league itself, each started by an admin of its own (#1861) and with the sync run it ran, and
 * half each on an event of its own and failed, so every job's league and event names are read
 * (#1887) and every job is in the default view of what a root admin acts on (#3297).
 */
async function seedLeagueActivity(jobs: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Activity Tour ${suffix}` } });
  for (let index = 0; index < jobs; index += 1) {
    const onLeague = index % 2 === 0;
    const event = onLeague ? null : await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026 + index), name: `Activity Open ${suffix} ${String(index)}`, slots: [{ startsAt: new Date(Date.now() + 7 * DAY) }] });
    const job = await prisma.backgroundJob.create({
      data: event === null
        ? { type: 'SYNC_LEAGUE_EVENTS', trigger: 'ADMIN', startedAs: 'FOLLOW_UP', startedByUserId: (await createTestUser()).user.id, payload: { of: 'ALL_SEASONS', sportLeagueId: sportLeague.id }, sportLeagueId: sportLeague.id, status: 'SUCCEEDED', completedAt: new Date(), result: { created: index } }
        : { type: 'ACTIVATE_EVENT_CONTESTS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { sportEventId: event.id }, sportEventId: event.id, status: 'FAILED', completedAt: new Date(), lastError: 'Down for a moment.' },
    });
    if (onLeague) {
      await prisma.providerSyncRun.create({
        data: {
          kind: 'EVENTS', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: sportLeague.id,
          backgroundJobId: job.id, status: ProviderSyncRunStatus.COMPLETED,
        },
      });
    }
  }
  return { sportLeague, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * Rate-limited jobs on both providers: one failed on a sport league the golf provider syncs, and one waiting to retry tomorrow on an event of each provider, so the provider list reads their
 * events, all at once.
 */
async function seedRateLimitedJobs() {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Limited Tour ${suffix}` },
  });
  await syncLeagueTo(prisma, sportLeague.id, 'pga');
  // One after the other: the first makes the league's slot definition the second reuses.
  const limitedEvent = async (owner: { providerName: string }) => createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026), name: `Limited ${owner.providerName} ${suffix}`, slots: [{ startsAt: new Date(Date.now() + 7 * DAY) }] });
  const events = [await limitedEvent(provider), await limitedEvent(tennisProvider)];
  // An event's job is its league's sync provider's, whether or not the event holds its own id there
  // (a Season slate's event holds none, #2338): both events' jobs are BALLDONTLIE's. The tennis
  // provider syncs no league, so it counts none.
  await mapEventToProvider(prisma, events[0].id, { providerCode: provider.providerCode, externalId: `limited-${suffix}` });
  // The league's sync ran into the provider's rate limit and failed for good, as the job runner leaves it.
  await failedJob(getAppPrisma(), { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: { of: 'ALL_SEASONS', sportLeagueId: sportLeague.id }, sportLeagueId: sportLeague.id, start: { trigger: JobTrigger.SYSTEM }, startedAs: JobStartedAs.FOLLOW_UP }, JobErrorType.RATE_LIMITED);
  await prisma.backgroundJob.createMany({
    data: [
      ...events.map((event) => ({
        type: 'ACTIVATE_EVENT_CONTESTS' as const, trigger: 'SYSTEM' as const, startedAs: 'FOLLOW_UP' as const, payload: { sportEventId: event.id },
        sportEventId: event.id, status: 'QUEUED' as const, errorType: 'RATE_LIMITED' as const, startedAt: new Date(), runAt: new Date(Date.now() + DAY),
      })),
    ],
  });
}

/** A root admin, and `leagues` synced sport leagues, each with a sync of its own that ran into the provider's rate limit. */
async function seedSyncedLeagues(leagues: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  for (let index = 0; index < leagues; index += 1) {
    const league = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Counted Tour ${suffix} ${String(index)}` },
    });
    await syncLeagueTo(prisma, league.id, 'pga');
    await failedJob(getAppPrisma(), { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: { of: 'ALL_SEASONS', sportLeagueId: league.id }, sportLeagueId: league.id, start: { trigger: JobTrigger.SYSTEM }, startedAs: JobStartedAs.FOLLOW_UP }, JobErrorType.RATE_LIMITED);
  }
  return createTestUser({ isRootAdmin: true });
}

/** A root admin, and one sync run whose diagnostics hold `rows` written field rows. */
async function seedSyncRunDetails(rows: number) {
  const run = await getPrisma().providerSyncRun.create({
    data: {
      kind: 'SCORES',
      trigger: 'SCHEDULE',
      providerId: BALLDONTLIE_TEST_PROVIDER_ID,
      status: ProviderSyncRunStatus.COMPLETED,
      detailsJson: {
        writeDiagnostics: {
          summary: { total: rows, unchanged: 0, created: rows, updated: 0, deleted: 0 },
          rows: Array.from({ length: rows }, (_, index) => ({
            id: `row-${String(index)}`, entityType: 'SportEventParticipant', disposition: 'CREATED', name: `Golfer ${String(index)}`,
          })),
        },
      },
    },
  });
  return { run, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A root admin, and `findings` sync findings, each on its own league and event, from the BALLDONTLIE
 * Provider row, and waived by its own admin, so every relation the list shows differs per row.
 */
async function seedSyncFindings(findings: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const providerRow = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
  for (let index = 0; index < findings; index += 1) {
    const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Findings Tour ${suffix} ${String(index)}` } });
    const event = await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026), name: `Findings Open ${suffix} ${String(index)}`, slots: [{ startsAt: new Date(Date.now() + 7 * DAY) }] });
    const changer = await createTestUser({ isRootAdmin: true });
    await prisma.providerSyncFinding.create({
      data: {
        kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.WAIVED,
        sportLeagueId: sportLeague.id, sportEventId: event.id, providerId: providerRow.id, providerValue: `golfer-${suffix}-${String(index)}`,
        waiveNote: 'An amateur the feed lists', statusChangedByUserId: changer.user.id,
        firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
      },
    });
  }
  return createTestUser({ isRootAdmin: true });
}

/**
 * `findings` open Re-settle findings (RESULT_CHANGED_AFTER_SETTLEMENT), each on a slot of its own
 * league with a correction's Re-settle waiting under the slot's key (#3088), so the list reads
 * every slot's waiting job.
 */
async function seedQueuedResettleFindings(findings: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  for (let index = 0; index < findings; index += 1) {
    const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Resettle Tour ${suffix} ${String(index)}` } });
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2026);
    const seasonSlotId = await testSlotIdIn(prisma, sportLeague.id, sportLeagueSeasonId, new Date(Date.now() - 7 * DAY));
    const event = await createEventOnSlots(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId, name: `Resettle Open ${suffix} ${String(index)}`, seasonSlotIds: [seasonSlotId] });
    await prisma.providerSyncFinding.create({
      data: {
        kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN,
        sportLeagueId: sportLeague.id, sportEventId: event.id, seasonSlotId,
        firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
      },
    });
    const runAt = new Date(Date.now() + 30 * 60_000);
    await asWriteRoute(() => integrationAdapters(getAppPrisma()).backgroundJobs.enqueueReturning(
      resettleSlotContestsJob(systemJobRequests(getAppPrisma()), { of: ResettleOf.CORRECTION, seasonSlotId, sportEventId: event.id, requestedAt: runAt }, runAt),
    ));
  }
  return createTestUser({ isRootAdmin: true });
}

/** `each` failed emails of two kinds, every one with an error of its own, after a sent one of each: one Findings row a kind. */
async function seedFailedEmails(each: number) {
  const email = { subjectKind: 'NONE', fromName: 'Scaling', fromAddress: 'scaling@integration.test' } as const;
  await getPrisma().emailMessage.createMany({
    data: (['EMAIL_TEST', 'PASSWORD_CHANGED'] as const).flatMap((templateKey) => {
      const recipient = () => { const address = `failed-${randomUUID()}@integration.test`; return { recipientEmail: address, recipientKey: address }; };
      return [
        { ...email, ...recipient(), templateKey, status: 'SENT' as const, sentAt: new Date(), createdAt: new Date(Date.now() - DAY) },
        ...Array.from({ length: each }, (_, index) => ({ ...email, ...recipient(), templateKey, status: 'FAILED' as const, lastError: `Refused ${String(index)}` })),
      ];
    }),
  });
}

/**
 * `rows` sync findings (as `seedSyncFindings`) and, for each of their leagues, a rating job that
 * failed for good and is open, and one a newer success of its league's rating did, which Findings
 * leaves out: every failed job's subject is read with the newest success of it.
 */
async function seedFindingsRows(rows: number) {
  const rootAdmin = await seedSyncFindings(rows);
  await seedFailedEmails(rows);
  const leagues = await getPrisma().providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT }, select: { sportLeagueId: true }, orderBy: { createdAt: 'desc' }, take: rows });
  for (const { sportLeagueId } of leagues) {
    const request = rateLeaguePlayersRequest(systemJobRequests(getAppPrisma()), sportLeagueId);
    await failedJob(getAppPrisma(), request, JobErrorType.BAD_DATA, new Date(Date.now() - 2 * DAY));
    await succeededJob(getAppPrisma(), request, new Date(Date.now() - DAY));
    await failedJob(getAppPrisma(), request, JobErrorType.BAD_DATA);
    await partlyFailedJob(getAppPrisma(), slotSettleRequest());
  }
  return rootAdmin;
}

/** A slot's settle, whose contests are its items (#4552). */
const slotSettleRequest = () => systemJobRequests(getAppPrisma()).request(BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: randomUUID(), settleAt: new Date().toISOString() }, { dedupeKey: null });

/** A root admin, and a slot's settle that finished with `items` failed items and one done. */
async function seedJobItems(items: number) {
  const jobId = await partlyFailedJob(getAppPrisma(), slotSettleRequest());
  await getPrisma().jobItem.createMany({ data: Array.from({ length: items - 1 }, (_, index) => ({ jobId, code: `FAILED_${String(index)}`, name: `Failed item ${String(index)}`, status: 'FAILED' as const, attempts: 4, completedAt: new Date(), errorType: JobErrorType.BAD_DATA, lastError: 'failed in a test' })) });
  return { jobId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A root admin and a golf tour synced from the PGA TOUR with `slots` name-matched tournament slots,
 * two patterns each, and the OPEN SLOT_NAME_UNMATCHED finding whose "link to existing" offers them.
 */
async function seedSlotNameChoices(slots: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Name Tour ${randomUUID().slice(0, 8)}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'pga');
  const [seasonId] = await syncSeasonsTo(prisma, sportLeague.id, sportLeagueProviderMappingId, [2027]);
  for (let index = 0; index < slots; index += 1) {
    const slotDefinitionId = await nameSlotDefinitionFor(prisma, { sportLeagueId: sportLeague.id, sportLeagueProviderMappingId, pattern: `open ${String(index)}`, seasonIds: [seasonId], covered: false });
    await prisma.sportLeagueCompetitionSlotProviderMapping.create({ data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: slotDefinitionId, sportLeagueProviderMappingId, matchType: 'NAME_PATTERN', providerValue: `the open ${String(index)}` } });
  }
  const providerRow = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
  const finding = await prisma.providerSyncFinding.create({
    data: {
      kind: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: sportLeague.id, providerId: providerRow.id,
      providerValue: 'the new open', providerValueName: 'The New Open', firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
    },
  });
  return { finding, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A root admin, and `leagues` synced golf sport leagues of one run, each with what every column of
 * the Sports page reads (#1847): an upcoming event with a scheduled round, a draft its automatic
 * release held, a failed event list run and a completed field run.
 */
/** A golf league for the setup checks read, switched on or not, with its events provider chosen. */
async function setupCheckLeague(isActive: boolean) {
  const prisma = getPrisma();
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: (await golf()).id, name: `Setup Tour ${randomUUID().slice(0, 8)}`, isActive } });
  return { sportLeagueId: sportLeague.id, mappingId: await syncLeagueTo(prisma, sportLeague.id, 'pga') };
}

/** A league not yet switched on with `seasons` Seasons the sync reads, each with a slot placed by its date window and not dated yet. */
async function seedSetupCheckSeasons(seasons: number) {
  const prisma = getPrisma();
  const { sportLeagueId, mappingId } = await setupCheckLeague(false);
  const first = new Date().getUTCFullYear();
  const seasonIds = await syncSeasonsTo(prisma, sportLeagueId, mappingId, Array.from({ length: seasons }, (_, index) => first + index));
  const slotIds = [];
  for (const seasonId of seasonIds) slotIds.push(await undatedSyncedSlotIdIn(prisma, sportLeagueId, seasonId));
  const definitions = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: slotIds } }, select: { sportLeagueCompetitionSlotId: true }, distinct: ['sportLeagueCompetitionSlotId'] });
  await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
    data: definitions.map(({ sportLeagueCompetitionSlotId }) => ({ sportLeagueId, sportLeagueCompetitionSlotId, sportLeagueProviderMappingId: mappingId, matchType: 'DATE_WINDOW' as const, providerValue: null })),
  });
  return { sportLeagueId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A switched-on league with `findings` open slot code findings needing action, one per code the feed sent. */
async function seedSetupCheckFindings(findings: number) {
  const { sportLeagueId } = await setupCheckLeague(true);
  const at = new Date();
  await getPrisma().providerSyncFinding.createMany({
    data: Array.from({ length: findings }, () => ({
      kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN,
      sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerValue: randomUUID(), firstSeenAt: at, lastSeenAt: at, statusChangedAt: at,
    })),
  });
  return { sportLeagueId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

async function seedSportLeagueOverviews(leagues: number) {
  const prisma = getPrisma();
  await seedFailedEmails(leagues);
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  for (let index = 0; index < leagues; index += 1) {
    const name = `Overview Tour ${suffix} ${String(index)}`;
    const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name } });
    await syncLeagueTo(prisma, sportLeague.id, 'pga');
    // Its current Season gives the row its season (#2003).
    await withCurrentSeason(prisma, sportLeague.id, 2026);
    const event = async (key: string, eventYear: number, status?: 'DRAFT') => createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, eventYear), name: `${name} ${key}`, status, slots: [{ startsAt: new Date(Date.now() + 7 * DAY) }] });
    const upcoming = await event('upcoming', 2026);
    await createEventRounds(prisma, upcoming.id, 1);
    // A Game whose result is overdue, which the Findings chip counts (#2013).
    await prisma.providerSyncFinding.create({
      data: {
        kind: 'GAME_OVERDUE', severity: 'WARNING', status: 'OPEN', sportLeagueId: sportLeague.id, sportEventId: upcoming.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        providerValue: randomUUID(), firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
      },
    });
    // Held by the auto-release check, which records why.
    const held = await event('held', 2027, 'DRAFT');
    await asWriteRoute(() => integrationOwners().events.sportEvents.recordAutoReleaseCheck(held.id, { checkedAt: new Date(), outcome: 'HELD', failedChecks: ['TIERS_ASSIGNED'] }));
    const failed = await prisma.providerSyncRun.create({
      data: { kind: 'EVENTS', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: sportLeague.id, status: ProviderSyncRunStatus.FAILED, outcomeCode: 'INTERRUPTED', errorCount: 1 },
    });
    await prisma.providerSyncRun.create({ data: { kind: 'FIELD', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: sportLeague.id, status: ProviderSyncRunStatus.COMPLETED } });
    // The failed run's open Sync failed finding is what the Sync chip shows (#2092).
    await prisma.providerSyncFinding.create({
      data: {
        kind: 'SYNC_FAILED', severity: 'ERROR', status: 'OPEN', sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        syncKind: 'EVENTS', syncRunId: failed.id, providerValue: randomUUID(), firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
      },
    });
    // Its rating job failed for good, a failure that needs a root admin, which Findings counts (#3309).
    await failedJob(getAppPrisma(), rateLeaguePlayersRequest(systemJobRequests(getAppPrisma()), sportLeague.id), JobErrorType.BAD_DATA);
  }
  return { suffix, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * `leagues` leagues, each with a commissioner, a member and an open contest, and a root admin:
 * every row of the Customers › Leagues grid has an owner and counts to read.
 */
async function seedCustomerLeagues(leagues: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  for (let index = 0; index < leagues; index += 1) {
    const commissioner = await createTestUser({ displayName: `Owner ${suffix}${String(index)}` });
    const member = await createTestUser({ displayName: `Member ${suffix}${String(index)}` });
    const league = await prisma.league.create({
      data: { cupName: 'Customers Cup', leagueCode: `CU${suffix.toUpperCase()}${String(index)}`, name: `Customers League ${suffix} ${String(index)}` },
    });
    await prisma.leagueMembership.createMany({
      data: [
        { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER', status: 'ACTIVE' },
        { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' },
      ],
    });
  }
  return createTestUser({ isRootAdmin: true });
}

/** `users` users, each in a league of their own, and a root admin: every Users row has leagues to read. */
async function seedCustomerUsers(users: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  for (let index = 0; index < users; index += 1) {
    const user = await createTestUser({ displayName: `Customer ${suffix}${String(index)}` });
    const league = await prisma.league.create({
      data: { cupName: 'Customers Cup', leagueCode: `CV${suffix.toUpperCase()}${String(index)}`, name: `Customer League ${suffix} ${String(index)}` },
    });
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: user.user.id, role: 'COMMISSIONER', status: 'ACTIVE' } });
  }
  return createTestUser({ isRootAdmin: true });
}

/** A synced sport league of its own with `events` events, each with a field, a round and a field run, every other one a held draft and the rest in play (#1865). */
async function seedLeagueEventOverviews(events: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `League Page Tour ${suffix}` } });
  await syncLeagueTo(prisma, sportLeague.id, 'pga');
  for (let index = 0; index < events; index += 1) {
    const inPlay = index % 2 === 0;
    const startDate = new Date(Date.now() + (inPlay ? -3 : 3) * DAY);
    const event = await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026), name: `League Page Open ${suffix} ${String(index)}`, status: inPlay ? 'IN_PROGRESS' : 'DRAFT', slots: [{ startsAt: startDate }] });
    if (!inPlay) await asWriteRoute(() => integrationOwners().events.sportEvents.recordAutoReleaseCheck(event.id, { checkedAt: new Date(), outcome: 'HELD', failedChecks: ['TIERS_ASSIGNED'] }));
    const [round] = await createEventRounds(prisma, event.id, 1);
    // The round's FIELD match, as the field sync adds it.
    await asWriteRoute(() => createMatches(getAppPrisma(), [{ sportEventId: event.id, sportEventRoundId: round.id, matchNumber: 1, scheduledDate: startDate, scheduledDatePrecision: StartPrecision.DATE_TIME, status: MATCH_INITIAL_STATUS }]));
    const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `League Page Golfer ${suffix} ${String(index)}`, participantType: 'INDIVIDUAL' } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id } });
    await prisma.providerSyncRun.create({
      data: { kind: 'FIELD', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: sportLeague.id, sportEventId: event.id, status: ProviderSyncRunStatus.FAILED },
    });
  }
  return { sportLeagueId: sportLeague.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A sport league of its own with `participants` golfers, every other one mapped to a feed id. */
async function seedLeagueParticipantOverviews(participants: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `League Page Roster ${suffix}` } });
  for (let index = 0; index < participants; index += 1) {
    const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Roster Golfer ${suffix} ${String(index)}`, participantType: 'INDIVIDUAL', ranking: index + 1 } });
    if (index % 2 === 0) {
      await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: golfer.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: `golfer-${suffix}-${String(index)}`, lastSeenAt: new Date() } });
    }
  }
  return { sportLeagueId: sportLeague.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A football league of its own with `participants` players, each on its current Season's roster on one team at one position (#2025). */
async function seedRosteredParticipantOverviews(participants: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `League Page Rostered ${suffix}` });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('A test sport league starts with a current Season.');
  const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Rostered Team ${suffix}`, participantType: 'TEAM' } });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: sportLeague.id, code: 'QB', displayOrder: 1, isFieldEligible: true } });
  const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, participantId: team.id }, select: { id: true } });
  for (let index = 0; index < participants; index += 1) {
    const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Rostered Player ${suffix} ${String(index)}`, participantType: 'INDIVIDUAL' } });
    await prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, participantId: player.id, seasonTeamId: seasonTeam.id, sportLeaguePositionId: position.id, lastSeenAt: new Date() },
    });
  }
  return { sportLeagueId: sportLeague.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A sport league of `positions` positions, each named by two provider codes on the league's mapping. */
async function seedLeaguePositions(positions: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `League Page Positions ${randomUUID().slice(0, 8)}` } });
  const mappingId = await syncLeagueTo(prisma, sportLeague.id, 'pga');
  for (let index = 0; index < positions; index += 1) {
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: sportLeague.id, code: `P${String(index)}`, displayOrder: index + 1, isFieldEligible: index % 2 === 0 } });
    await prisma.sportLeaguePositionProviderMapping.createMany({
      data: ['A', 'B'].map((letter) => ({ sportLeagueId: sportLeague.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId: mappingId, providerCode: `${letter}${String(index)}` })),
    });
  }
  return { sportLeagueId: sportLeague.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A sport league of `conferences` conferences, each with two divisions, every row named by one provider code on the league's mapping (#2052). */
async function seedLeagueConferences(conferences: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `League Page Conferences ${randomUUID().slice(0, 8)}` } });
  const mappingId = await syncLeagueTo(prisma, sportLeague.id, 'pga');
  for (let index = 0; index < conferences; index += 1) {
    const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: sportLeague.id, code: `C${String(index)}`, name: `Conference ${String(index)}`, description: 'A test conference.', displayOrder: index + 1 } });
    await prisma.sportLeagueConferenceProviderMapping.create({ data: { sportLeagueId: sportLeague.id, conferenceId: conference.id, sportLeagueProviderMappingId: mappingId, providerCode: `C${String(index)}` } });
    for (const code of ['EAST', 'WEST']) {
      const division = await prisma.sportLeagueConferenceDivision.create({ data: { sportLeagueId: sportLeague.id, conferenceId: conference.id, code, name: `${code} ${String(index)}`, description: 'A test division.', displayOrder: code === 'EAST' ? 1 : 2 } });
      await prisma.sportLeagueConferenceDivisionProviderMapping.create({ data: { sportLeagueId: sportLeague.id, conferenceId: conference.id, divisionId: division.id, sportLeagueProviderMappingId: mappingId, providerCode: code } });
    }
  }
  return { sportLeagueId: sportLeague.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A basketball league of its own with a regular phase's one competition of `slots` weeks, each matched to its
 * provider by calendar week (#2002).
 */
async function seedLeagueStructure(slots: number) {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `League Page Structure ${randomUUID().slice(0, 8)}` } });
  const mappingId = await syncLeagueTo(prisma, sportLeague.id, 'nba');
  const phase = await prisma.sportLeaguePhase.create({ data: { sportLeagueId: sportLeague.id, phase: 'REGULAR', isSynced: true } });
  const competition = await prisma.sportLeagueCompetition.create({ data: { sportLeagueId: sportLeague.id, sportLeaguePhaseId: phase.id, leaguePhase: phase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'REGULAR', orderIndex: 1 } });
  for (let week = 1; week <= slots; week += 1) {
    await prisma.sportLeagueCompetitionSlot.create({
      data: {
        sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competition.id, key: `WEEK_${String(week)}`, slotKind: 'WEEK', weekNumber: week,
        awardsTrophy: false, squaresEligible: false, isNeutralSite: false, seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
        matchFormat: 'HEAD_TO_HEAD', canEndTied: false, periodUnit: 'QUARTER', periodCount: 4,
        providerMappings: { create: { sportLeagueProviderMappingId: mappingId, matchType: 'CALENDAR_WEEK' } },
      },
    });
  }
  return { sportLeagueId: sportLeague.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A Season slot whose competition has `groups` seed groups, each named afresh each Season and
 * every other one named this Season (10h.2f): the seed groups read lists them all.
 */
async function seedSeasonSeedGroups(groups: number) {
  const prisma = getPrisma();
  const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.BASKETBALL, name: `Region League ${randomUUID().slice(0, 8)}` });
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, 2026);
  const { event } = await createEventOnRoundSlots(prisma, { sportLeagueId, sportLeagueSeasonId, name: 'Region Playoffs', status: 'DRAFT' }, [{ slotKind: 'ROUND_OF_64', startsAt: new Date('2026-03-19T16:00:00.000Z') }], { isTestData: false });
  const slot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
    where: { eventSlot: { sportEventId: event.id } },
    select: { id: true, sportLeagueSeasonCompetitionId: true, definition: { select: { sportLeagueCompetitionId: true } } },
  });
  const sportLeagueCompetitionId = slot.definition.sportLeagueCompetitionId;
  for (let index = 1; index <= groups; index += 1) {
    const group = await prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId, code: `REGION_${String(index)}`, name: `Region ${String(index)}`, description: 'A region named each Season.', orderIndex: index, namedPerSeason: true },
    });
    if (index % 2 === 0) {
      await prisma.sportLeagueSeasonCompetitionSeedGroup.create({ data: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId, seedGroupId: group.id, name: `Host ${String(index)}` } });
    }
  }
  return { seasonSlotId: slot.id, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

describe('root admin reads cost the same statements for 2 rows as for 20', () => {
  it('GET a Season slot\'s seed groups with their names this Season: the same statements for 2 groups as for 20 (10h.2f)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/season-slots/{seasonSlotId}/seed-groups',
      seed: seedSeasonSeedGroups,
      call: ({ seasonSlotId, rootAdmin }) => get(`/api/v1/events/season-slots/${seasonSlotId}/seed-groups`, rootAdmin),
      rowsShown: (response) => okBody(response, SeasonSeedGroupListResponseSchema).groups.length,
    });
  });

  it("GET a participant's provider mappings: the same statements for 2 mappings as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/participants/{id}/provider-mappings',
      seed: seedProviderMappings,
      call: ({ participant, rootAdmin }) => get(`/api/v1/participants/${participant.id}/provider-mappings`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueParticipantProviderMappingListResponseSchema).providerMappings.length,
    });
  });

  it("GET a provider's feed ids for a sport league: the same statements for 2 mapped golfers as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/participants/provider-mappings',
      seed: seedSportLeagueProviderMappings,
      call: ({ providerId, sportLeagueId, rootAdmin }) => get(`/api/v1/participants/provider-mappings?providerId=${providerId}&sportLeagueId=${sportLeagueId}`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueParticipantProviderMappingListResponseSchema).providerMappings.length,
    });
  });

  it("GET a settings group's history: the same statements for 2 changes by 2 admins as for 20 by 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/platform/settings/{key}/history',
      seed: seedSettingsChanges,
      call: (rootAdmin) => get(`/api/v1/platform/settings/${PLAN_SETTINGS.key}/history`, rootAdmin),
      rowsShown: (response) => okBody(response, SettingsChangeListSchema).changes.length,
    });
  });

  it('GET the sport league overview: the same statements for 2 leagues, each with its runs, held draft and an open finding, as for 20 (#1847, #1999)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/overview',
      seed: seedSportLeagueOverviews,
      call: ({ rootAdmin }) => get('/api/v1/sport-leagues/overview', rootAdmin),
      rowsShown: (response) => {
        const rows = okBody(response, SportLeagueOverviewListResponseSchema).sportLeagues.filter((row) => row.name.startsWith('Overview Tour'));
        // Every seeded league shows what was seeded for it, so a read that skipped one would show here.
        for (const row of rows) {
          expect(row.issues.map((issue) => [issue.type, issue.count])).toEqual([['FINDINGS', 1], ['SYNC', 1], ['RELEASE', 1]]);
          // Its Issues number counts the overdue game, the failed sync and its rating job that failed for good, findings needing action, but not the held draft (#3303, #3309).
          expect(row.issueCount).toBe(3);
          expect(row.season).not.toBeNull();
          // Every sync it runs (no roster or box score sync: no position codes, no player picks) reads the one feed it was mapped to, so the row names it for each and says they are one (#3478).
          expect(row.syncProviders.map((each) => [each.kind, each.providerCode])).toEqual(syncKindsRun({ syncsRoster: false, readsBoxScores: false }).map((kind) => [kind, ProviderCode.BALLDONTLIE]));
          expect(row.hasOneSyncProvider).toBe(true);
        }
        return rows.length;
      },
    });
  });

  it('GET every league for Customers: the same statements for 2 leagues, each with a commissioner and a member, as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/customers/leagues',
      seed: seedCustomerLeagues,
      call: (rootAdmin) => get('/api/v1/customers/leagues', rootAdmin),
      rowsShown: (response) => {
        const { leagues } = okBody(response, CustomerLeagueListResponseSchema);
        for (const league of leagues) {
          expect(league.memberCount).toBe(2);
          expect(league.commissioners).toHaveLength(1);
        }
        return leagues.length;
      },
    });
  });

  it('GET every user for Customers: the same statements for 2 users, each in a league, as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/customers/users',
      seed: seedCustomerUsers,
      call: (rootAdmin) => get('/api/v1/customers/users', rootAdmin),
      rowsShown: (response) => okBody(response, CustomerUserListResponseSchema).users.filter((user) => user.leagues.length === 1).length,
    });
  });

  it('GET a sport league\'s events with their release, field, issues and last sync: the same statements for 2 events as for 20 (#1865)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/events/overview',
      seed: seedLeagueEventOverviews,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/events/overview`, rootAdmin),
      rowsShown: (response) => {
        const { events } = okBody(response, SportLeagueEventOverviewListResponseSchema);
        // Every event shows what was seeded for it, so a read that skipped one would show here.
        for (const event of events) {
          expect(event.fieldSize).toBe(1);
          expect(event.lastSyncedAt).not.toBeNull();
          expect(event.issues.map((issue) => issue.type)).toEqual(event.status === 'DRAFT' ? ['SYNC', 'RELEASE'] : ['SYNC']);
        }
        return events.length;
      },
    });
  });

  it('GET a sport league\'s participants with their feed ids: the same statements for 2 participants as for 20 (#1865)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/participants/overview',
      seed: seedLeagueParticipantOverviews,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/participants/overview`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueParticipantOverviewListResponseSchema).participants.length,
    });
  });

  it('GET a sport league\'s participants with their current Season\'s team and position: the same statements for 2 rostered players as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/participants/overview',
      seed: seedRosteredParticipantOverviews,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/participants/overview`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueParticipantOverviewListResponseSchema).participants.filter((participant) => participant.roster !== null).length,
    });
  });

  it('GET a sport league\'s positions with their provider codes: the same statements for 2 positions as for 20 (#2001)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/positions',
      seed: seedLeaguePositions,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/positions`, rootAdmin),
      rowsShown: (response) => {
        const { positions } = okBody(response, SportLeaguePositionListResponseSchema);
        // Every position shows both its codes, so a read that dropped the codes would show here.
        for (const position of positions) expect(position.providerCodes).toHaveLength(2);
        return positions.length;
      },
    });
  });

  it('GET a sport league\'s conferences with their divisions and provider codes: the same statements for 2 conferences as for 20 (#2052)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/conferences',
      seed: seedLeagueConferences,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/conferences`, rootAdmin),
      rowsShown: (response) => {
        const { conferences } = okBody(response, SportLeagueConferenceListResponseSchema);
        // Every conference shows its code and both divisions with theirs, so a read that dropped either would show here.
        for (const conference of conferences) {
          expect(conference.providerCodes).toHaveLength(1);
          expect(conference.divisions.map((division) => division.providerCodes.length)).toEqual([1, 1]);
        }
        return conferences.length;
      },
    });
  });

  it('GET a sport league\'s structure with each slot\'s provider mappings: the same statements for 2 slots as for 20 (#2002)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/structure',
      seed: seedLeagueStructure,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/structure`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueStructureResponseSchema).phases
        .flatMap((phase) => phase.competitions)
        .flatMap((competition) => competition.slots)
        .filter((slot) => slot.providerMappings.length === 1).length,
    });
  });

  it('GET the provider leagues a sport league may sync from: the league and its sport, two reads, and the enabled Provider rows as they are now, read with their enabled leagues, those leagues\' sports and their expected gaps, one read each (#3383), however many provider leagues it lists (#2064)', async () => {
    const prisma = getPrisma();
    const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Syncable Providers ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    await expectFixedQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/provider-leagues',
      fixedBy: 'the enabled Provider rows',
      call: () => get(`/api/v1/sport-leagues/${sportLeague.id}/provider-leagues`, rootAdmin),
      rowsShown: (response) => okBody(response, SyncableProviderLeagueListResponseSchema).providerLeagues.length,
      // The league read includes its sync rows per kind (#3288), none here: one more read.
      statements: 7,
    });
  });

  it('GET a sport league\'s syncs: one row per sync kind, from the league with its sport and its sync provider (its sync rows per kind, #3288, their mapping, its provider league, the provider and the gaps expected between loads one read each, #1997, #3366, #3282), whether its mapping names position codes (one read, #2025), whether it offers a player-pick contest (one read, #2026), its tier profile\'s sources (two reads, #2160) and the latest run of each kind in thirteen statements, however many runs (#1865)', async () => {
    const prisma = getPrisma();
    const sport = await golf();
    const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `League Page Syncs ${randomUUID().slice(0, 8)}` } });
    await syncLeagueTo(prisma, sportLeague.id, 'pga');
    await prisma.providerSyncRun.createMany({
      data: Array.from({ length: 20 }, (_, index) => ({
        kind: (['EVENTS', 'FIELD', 'SCORES'] as const)[index % 3], trigger: 'SCHEDULE' as const, providerId: BALLDONTLIE_TEST_PROVIDER_ID, 
        sportLeagueId: sportLeague.id, status: ProviderSyncRunStatus.COMPLETED, createdAt: new Date(Date.now() - index * 60_000),
      })),
    });
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    await expectFixedQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/syncs',
      fixedBy: 'the sync kinds',
      call: () => get(`/api/v1/sport-leagues/${sportLeague.id}/syncs`, rootAdmin),
      rowsShown: (response) => {
        const { syncs } = okBody(response, SportLeagueSyncListResponseSchema);
        expect(syncs.map((sync) => [sync.kind, sync.health])).toEqual([['EVENTS', 'OK'], ['FIELD', 'OK'], ['SCORES', 'OK']]);
        return syncs.length;
      },
      statements: 13,
    });
  });

  it('GET a sport league\'s Activity in its default view of what a root admin acts on: the same statements for 2 jobs, on the league and its events, as for 20, each with its sync runs, the admin who started it and its league and event names', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/activity/',
      seed: seedLeagueActivity,
      call: ({ sportLeague, rootAdmin }) => get(`/api/v1/activity/?sportLeagueId=${sportLeague.id}`, rootAdmin),
      rowsShown: (response) => okBody(response, ActivityListResponseSchema).jobs.length,
    });
  });

  it('GET every job of a sport league\'s Activity (view=ALL): the same statements for 2 jobs as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/activity/',
      seed: seedLeagueActivity,
      call: ({ sportLeague, rootAdmin }) => get(`/api/v1/activity/?sportLeagueId=${sportLeague.id}&view=ALL`, rootAdmin),
      rowsShown: (response) => okBody(response, ActivityListResponseSchema).jobs.length,
    });
  });

  it('GET one background job, its items not done and its items done: the same statements for a job with 2 items as for 20 (#4495)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/activity/jobs/{jobId}/items/not-done',
      seed: seedJobItems,
      call: ({ jobId, rootAdmin }) => get(`/api/v1/activity/jobs/${jobId}/items/not-done`, rootAdmin),
      rowsShown: (response) => okBody(response, zActivityJobItemListResponse).items.length,
    });
    await expectConstantQueries({
      route: 'GET /api/v1/activity/jobs/{jobId}/items/done',
      seed: async (items: number) => {
        const seeded = await seedJobItems(items + 1);
        await getPrisma().jobItem.updateMany({ where: { jobId: seeded.jobId, code: { startsWith: 'FAILED_' } }, data: { status: 'SUCCEEDED', changedCount: 1, errorType: null, lastError: null } });
        return seeded;
      },
      call: ({ jobId, rootAdmin }) => get(`/api/v1/activity/jobs/${jobId}/items/done`, rootAdmin),
      rowsShown: (response) => okBody(response, zActivityJobItemListResponse).items.length,
    });
    await expectConstantQueries({
      route: 'GET /api/v1/activity/jobs/{jobId}',
      seed: seedJobItems,
      call: ({ jobId, rootAdmin }) => get(`/api/v1/activity/jobs/${jobId}`, rootAdmin),
      rowsShown: (response) => okBody(response, zActivityJobDetailResponse).job.items?.failed ?? 0,
    });
  });

  it("GET a sync run: the same statements for 2 diagnostic rows as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/sync-runs/{syncRunId}',
      seed: seedSyncRunDetails,
      call: ({ run, rootAdmin }) => get(`/api/v1/ingestion/sync-runs/${run.id}`, rootAdmin),
      rowsShown: (response) => okBody(response, ProviderSyncRunDetailDtoSchema).details?.writeDiagnostics?.rows.length ?? 0,
    });
  });

  it('GET the sync findings: the same statements for 2 findings as for 20, each with its league and sport, event, Provider and the admin who set its status', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/findings/',
      seed: seedSyncFindings,
      call: (rootAdmin) => get('/api/v1/ingestion/findings/', rootAdmin),
      rowsShown: (response) => syncFindingsIn(okBody(response, zFindingsListResponse)).length,
    });
  });

  it('GET the sync findings: the same statements for 2 Re-settle findings as for 20, each saying when its slot\'s waiting Re-settle is due (#3088)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/findings/',
      seed: seedQueuedResettleFindings,
      call: (rootAdmin) => get('/api/v1/ingestion/findings/', rootAdmin),
      rowsShown: (response) => syncFindingsIn(okBody(response, zFindingsListResponse)).filter((finding) => finding.resettleQueuedAt !== null).length,
    });
  });

  it('GET every Findings row: the same statements for 2 sync findings, 2 open jobs that failed and 2 that finished with failed items, and 2 a newer success did, and 2 failed emails of each of two kinds, as for 20 of each (#3309, #4495, #4595)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/findings/',
      seed: seedFindingsRows,
      call: (rootAdmin) => get('/api/v1/ingestion/findings/', rootAdmin),
      rowsShown: (response) => {
        const { rows } = okBody(response, zFindingsListResponse);
        expect(rows.flatMap((row) => (row.failedEmail === null ? [] : [row.failedEmail.templateKey])).sort()).toEqual(['EMAIL_TEST', 'PASSWORD_CHANGED']);
        return rows.filter((row) => row.failedJob !== null).length;
      },
    });
  });

  it('GET the count of findings needing action: the same statements for 2 leagues, each with an overdue game, a failed sync and a failed job, and 2 failed emails, as for 20 (#3308, #3303, #3309, #4595)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/sync-findings/counts',
      seed: seedSportLeagueOverviews,
      call: ({ rootAdmin }) => get('/api/v1/ingestion/sync-findings/counts', rootAdmin),
      rowsShown: (response) => {
        const body = okBody(response, ProviderSyncFindingCountsResponseSchema);
        expect(body.needsAction).toBe(body.sportLeagues.reduce((sum, league) => sum + league.count, 0) + body.withoutSportLeague);
        return body.sportLeagues.length;
      },
    });
  });

  it('GET a sport league\'s setup checks before switch-on: the same statements for 2 Seasons, each with a slot needing dates, as for 20 (#3303)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/setup-checks',
      seed: seedSetupCheckSeasons,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/setup-checks`, rootAdmin),
      rowsShown: (response) => okBody(response, zSportLeagueSetupCheckListResponse).checks.find((check) => check.key === SportLeagueSetupCheckKey.SLOTS_DATED)?.failingCount ?? 0,
    });
  });

  it('GET a sport league\'s setup checks once switched on: the same statements for 2 open findings needing action as for 20, counted and the first read in two statements (#3303)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/setup-checks',
      seed: seedSetupCheckFindings,
      call: ({ sportLeagueId, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeagueId}/setup-checks`, rootAdmin),
      rowsShown: (response) => okBody(response, zSportLeagueSetupCheckListResponse).checks.find((check) => check.key === SportLeagueSetupCheckKey.SLOTS_MATCHED)?.failingCount ?? 0,
    });
  });

  it('GET a tournament-name finding\'s slot choices: the same statements for 2 slots as for 20, each with its patterns', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/sync-findings/{findingId}/slot-choices',
      seed: seedSlotNameChoices,
      call: ({ finding, rootAdmin }) => get(`/api/v1/ingestion/sync-findings/${finding.id}/slot-choices`, rootAdmin),
      rowsShown: (response) => okBody(response, ProviderSyncFindingSlotChoiceListResponseSchema).slots.filter((slot) => slot.patterns.length === 2).length,
    });
  });

  it('GET one sync finding: its actions are fixed by its kind and status, read with its league, sport, event, Provider and changer, one statement each', async () => {
    const rootAdmin = await seedSyncFindings(1);
    const finding = await getPrisma().providerSyncFinding.update({
      where: { id: (await getPrisma().providerSyncFinding.findFirstOrThrow({ orderBy: { createdAt: 'desc' } })).id },
      data: { status: ProviderSyncFindingStatus.OPEN, waiveNote: null },
    });

    await expectFixedQueries({
      route: 'GET /api/v1/ingestion/sync-findings/{findingId}',
      fixedBy: 'the actions an OPEN unmapped participant offers',
      call: () => get(`/api/v1/ingestion/sync-findings/${finding.id}`, rootAdmin),
      rowsShown: (response) => okBody(response, ProviderSyncFindingResponseSchema).finding.actions.length,
      statements: 6,
    });
  });
});

/** Saves the group's defaults as its value, as `admin`, so the group names who last saved it. */
async function saveSettings<T>(group: SettingsGroup<T>) {
  const admin = await createTestUser({ isRootAdmin: true });
  const response = await getApp().inject({
    method: 'PUT',
    url: `/api/v1/platform/settings/${group.key}`,
    headers: admin.headers,
    payload: { key: group.key, value: group.defaults('test'), expectedUpdatedAt: null },
  });
  expect(response.statusCode).toBe(200);
}

describe('fixed-length root admin lists cost the same statements every time', () => {
  it('GET the settings groups: one row per group, read from the stored rows, with the admins who saved them read in one query', async () => {
    await saveSettings(PLAN_SETTINGS);
    await saveSettings(BILLING_SETTINGS);
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectFixedQueries({
      route: 'GET /api/v1/platform/settings',
      fixedBy: 'the settings groups',
      call: () => get('/api/v1/platform/settings', rootAdmin),
      rowsShown: (response) => {
        const { groups } = okBody(response, SettingsGroupListSchema);
        expect(groups).toHaveLength(SETTINGS_GROUPS.length);
        expect(groups.filter((group) => group.updatedBy !== null)).toHaveLength(2);
        return groups.length;
      },
      // The stored rows, read fresh so another task's save shows (#3657), then the admins who saved them.
      statements: 2,
    });
  });

  it('GET one settings group: its value read from the stored rows, with the admin who saved it read in one query', async () => {
    await saveSettings(PLAN_SETTINGS);
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectFixedQueries({
      route: 'GET /api/v1/platform/settings/{key}',
      fixedBy: 'the plan caps its value lists',
      call: () => get(`/api/v1/platform/settings/${PLAN_SETTINGS.key}`, rootAdmin),
      rowsShown: (response) => {
        const group = okBody(response, SettingsGroupSchema);
        expect(group.updatedBy).not.toBeNull();
        if (group.key !== 'PLAN_CONFIG') throw new Error(`Read ${group.key} instead of the plan settings.`);
        return Object.keys(group.value.caps).length;
      },
      // The stored rows, read fresh so another task's save shows (#3657), then the admins who saved them.
      statements: 2,
    });
  });

  it('GET the ingestion schedule: every sync kind\'s policy from the settings in memory, with no query', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectFixedQueries({
      route: 'GET /api/v1/platform/ingestion-schedule',
      fixedBy: 'the sync kinds',
      call: () => get('/api/v1/platform/ingestion-schedule', rootAdmin),
      rowsShown: (response) => Object.keys(okBody(response, IngestionScheduleConfigSchema)).length,
      statements: 0,
    });
  });

  it('GET the system emails: one row per email key, with the 30-day sends counted and dated in two grouped queries (#1870)', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectFixedQueries({
      route: 'GET /api/v1/platform/emails/',
      fixedBy: 'the system email template keys',
      call: () => get('/api/v1/platform/emails/', rootAdmin),
      rowsShown: (response) => okBody(response, SystemEmailListResponseSchema).emails.length,
      statements: 2,
    });
  });

  it('GET the providers: the same statements for 2 synced sport leagues, each with a rate-limited sync, as for 20 (#4032)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/providers',
      seed: seedSyncedLeagues,
      call: (rootAdmin) => get('/api/v1/ingestion/providers', rootAdmin),
      rowsShown: (response) => {
        const summary = okBody(response, ProviderListResponseSchema).providers.find((each) => each.providerCode === provider.providerCode);
        expect(summary?.rateLimitedJobsLast24h).toBe(summary?.syncedSportLeagueCount);
        return summary?.syncedSportLeagueCount ?? 0;
      },
    });
  });

  it('GET the providers: one row per provider that has a row, and none for an adapter built here with no row, with its events, synced sport leagues and rate-limited jobs counted for every provider at once, and no live provider call (#1999)', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await seedRateLimitedJobs();
    await expectFixedQueries({
      route: 'GET /api/v1/ingestion/providers',
      fixedBy: 'the Provider rows',
      call: () => get('/api/v1/ingestion/providers', rootAdmin),
      rowsShown: (response) => {
        const { providers } = okBody(response, ProviderListResponseSchema);
        expect(providers.map((summary) => [summary.providerCode, summary.rateLimitedJobsLast24h])).toEqual([[provider.providerCode, 3], [ProviderCode.POOLMASTER, 0]]);
        return providers.length;
      },
      // The Provider rows, their leagues, those leagues' sports and their load expectations, one read
      // each (#3383, #3384); then one each for the synced leagues counted by provider (#4032), the last
      // hour's runs, the rate-limited jobs, the events counted by league, those leagues' event
      // providers, the event providers of the leagues with a rate-limited sync, and the links of the
      // events with a rate-limited job. The leagues counted and the leagues with a rate-limited sync
      // each name a provider league, whose provider is one more read of the provider data (#3994).
      statements: 13,
    });
  });
});
