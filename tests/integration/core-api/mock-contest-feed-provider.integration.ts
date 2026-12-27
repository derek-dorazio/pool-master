import { runEventFeeds } from '../../support/fetch-then-write';
import { calledVia, viaAdmin, viaJobHandler, viaSweep } from '../../support/in-memory-background-jobs';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { ownEventName } from '../../support/provider-own-event';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { feedScope } from '../../support/balldontlie-feed-scope';
import { expect } from '@jest/globals';
import { testDomainEvents } from '../../support/domain-events';
import { randomUUID } from 'node:crypto';
import { fieldWindowEventIds, ProviderCode, ProviderSyncKind, Sport } from '@poolmaster/shared/domain';
import type { SyncedLeagueRef } from '@poolmaster/shared/db';
import { ContestLeaderboardResponseSchema, type ContestLeaderboardResponse } from '@poolmaster/shared/dto';
import type { SportEventDetail } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import { createEventLifecycleService } from '../../../packages/core-api/src/modules/events/wiring';
import { MockContestFeedAdapter } from '../../support/mock-contest-feed-provider';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { EventFeedSync, publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core';
import { scoringFamilyForEvent } from '../../../packages/core-api/src/modules/scoring-families';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import type { IngestionScheduleConfig } from '../../../packages/shared/dto/config.dto';
import { SyncTick } from '../../../packages/core-api/src/modules/ingestion/sync-tick';
import { PrismaSyncDueWorkReader } from '../../../packages/core-api/src/adapters/prisma-sync-due-work-reader';
import { heldHere } from '../../support/job-locks';
import { IngestionService } from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { finishEventSlots } from '../finish-slots';
import { settleContestJobHandler } from '../../../packages/core-api/src/modules/contests/settle-slot-job-requests';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationEventSyncJobs,
  integrationEventDetailWrite,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationSyncFindings,
  integrationSettlementWiring, integrationAdapters,
  integrationEventDerivations, providerRowIdOf,
  viaFieldSyncUnit,
  integrationJobUnitOfWork,
  viaRootAdminWriteRoute,
  asJobUnit,
} from '../helpers';
import { startMockContestFeedProvider } from '../mock-contest-feed-provider-helper';
import { feedScopeOf, linkedProviderEvent, providerEventWhere } from '../../support/event-edition';

/** Persists a detail as its feed job does, for the event the test linked it to. */
const persistLinked = async (persistence: Pick<IngestionPersistence, 'persistEventDetailWithDiagnostics'>, detail: SportEventDetail) => persistence.persistEventDetailWithDiagnostics(detail, await feedScopeOf(getPrisma(), detail));
import { readStoredSyncRunDetails } from '../../support/sync-run-payload';
import {
  PrismaBackgroundJobRepository,
  PrismaProviderSyncRunRepository,
  PrismaSportEventRepository,
  PrismaSportLeagueRepository,
} from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { forgetKeptFields, forgetKeptLeaderboard } from '../../support/kept-reads';
import { golfRoundsOf } from '../../support/live-score-rounds';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { dateSyncedSlot } from '../../support/test-slots';
import { runnableSweep } from '../../support/runnable-sweep';
import { dueRowClaimsOver, rowLocksOver } from '../../support/lock-code';
import { selectSyncProvider } from '../../support/league-sync';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { JOB_UNIT_OF_WORK } from '../../../packages/core-api/src/core/unit-of-work';
import { scoreOfText } from '../../support/score-text';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

const providerCode = ProviderCode.BALLDONTLIE;
/** The mock feed's golf events: the fake answers as BALLDONTLIE, and its event ids start `golf-`. */
const MOCK_FEED_EVENTS = providerEventWhere(providerCode, { startsWith: 'golf-' });
const eventExternalId = 'golf-masters-2026';
const syncVerificationNow = new Date('2026-05-30T12:00:00.000Z');
const syncVerificationConfig: IngestionScheduleConfig = {
  FIELD: { intervals: { IN_SEASON: { intervalMinutes: 360 }, OFFSEASON: { intervalMinutes: 360 } } },
  SCORES: { enabled: false, intervals: { IN_SEASON: { intervalSeconds: 30 }, OFFSEASON: { intervalSeconds: 30 } } },
  ROSTER: { intervals: { IN_SEASON: { intervalMinutes: 1440 }, OFFSEASON: { intervalMinutes: 1440 } } },
  BOX_SCORES: { enabled: false, intervals: { IN_SEASON: { intervalSeconds: 600 }, OFFSEASON: { intervalSeconds: 600 } } },
  EVENTS: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 360 }, OFFSEASON: { intervalMinutes: 360 } } },
  seasonLeadDays: 0,
  nextSeasonLeadDays: 60,
};

function emptyLiveScorePersistenceResult() {
  return {
    updatesReturned: 0,
    updatesPersisted: 0,
    changed: [],
    updatesSkipped: 0,
    writeDiagnostics: {
      summary: {
        total: 0,
        unchanged: 0,
        created: 0,
        updated: 0,
        deleted: 0,
      },
      rows: [],
    },
  };
}

let mockProvider: Awaited<ReturnType<typeof startMockContestFeedProvider>>;
let importedParticipantExternalIds: string[] = [];
let integrationSetupComplete = false;

async function cleanupMockProviderImportData(): Promise<void> {
  if (!integrationSetupComplete) {
    return;
  }

  const prisma = getPrisma();
  // The fake answers as BALLDONTLIE (#2040), so this suite's rows are the mock feed's golf events
  // and the participants on their fields, not every BALLDONTLIE row.
  const fieldRows = await prisma.sportEventParticipant.findMany({
    where: { sportEvent: MOCK_FEED_EVENTS },
    select: { participantId: true },
  });
  const participantIds = [...new Set(fieldRows.map((row) => row.participantId))];

  // The rounds' FIELD matches name the golfers as sides (#2008).
  await prisma.sportEventRoundMatch.deleteMany({ where: { sportEvent: MOCK_FEED_EVENTS } });
  await prisma.sportEventSlotParticipantValuation.deleteMany({
    where: {
      sportEventParticipant: {
        sportEvent: MOCK_FEED_EVENTS,
      },
    },
  });
  await prisma.sportEventParticipantStanding.deleteMany({
    where: {
      sportEventParticipant: {
        sportEvent: MOCK_FEED_EVENTS,
      },
    },
  });
  await prisma.sportEventParticipant.deleteMany({
    where: {
      sportEvent: MOCK_FEED_EVENTS,
    },
  });
  await prisma.providerSyncRun.deleteMany({ where: { sportEvent: MOCK_FEED_EVENTS } });
  await prisma.sportEvent.deleteMany({ where: MOCK_FEED_EVENTS });
  if (participantIds.length > 0) {
    await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { participantId: { in: participantIds } } });
    // One still on another suite's field stays.
    await prisma.sportLeagueParticipant.deleteMany({ where: { id: { in: participantIds }, sportEventParticipants: { none: {} } } });
  }
  importedParticipantExternalIds = [];
}

// Sync runs complete asynchronously. The wait is a deadline, not an attempt count: 80 × 25 ms
// polls (about 2 s, plus query time) was enough locally, where the slowest run takes ~1 s under
// coverage, but not on a loaded CI runner — the field sync timed out there on #259 with no code
// change on that path. A stuck run still fails here, well inside Jest's 30 s test timeout.
/**
 * plans/147 — sync updates the events already linked to provider events and never creates
 * one, so a sync scenario starts where an admin would leave it: the `golf-major-2026`
 * scenario's events in the window created and linked. That is the fixed season these tests are
 * written against. The mock also serves the PGA TOUR and LPGA tour seeds (#383); they are left
 * unlinked, so they stay out of every sync these tests run.
 */
/**
 * Links an event to each golf-major-2026 provider event, as an admin creating each one from the
 * provider's catalog would: the field release and lock times are the provider's. Nothing
 * schedules a refresh of them afterwards (#126).
 */
async function linkProviderGolfEvents(from: Date, to: Date): Promise<number> {
  const adapter = new MockContestFeedAdapter(mockProvider.baseUrl);
  const events = (await adapter.getUpcomingEvents(Sport.GOLF, { from, to }))
    .filter((event) => adapter.scenarioIdOf(event.externalId) === 'golf-major-2026');
  for (const event of events) {
    await linkedProviderEvent(getPrisma(), {
      providerCode: event.providerCode,
      externalId: event.externalId,
      name: ownEventName(event),
      startDate: event.startDate,
    });
  }
  return events.length;
}

/**
 * Makes the leagues of the linked provider events synced from the provider league each event is
 * mapped under (#2086): an event's league is its Season's (#2004), and its provider mapping is kept
 * under that league's mapping, so selecting that mapping syncs the league.
 */
async function syncLinkedEventsLeagues(prisma: ReturnType<typeof getPrisma>): Promise<void> {
  const mappings = await prisma.sportEventProviderMapping.findMany({
    where: { provider: { code: ProviderCode.BALLDONTLIE }, sportEvent: { sportLeagueSeason: { sportLeague: { sport: { sport: Sport.GOLF } } } } },
    distinct: ['sportLeagueProviderMappingId'],
    select: { sportLeagueProviderMapping: { select: { id: true, sportLeagueId: true } } },
  });
  for (const { sportLeagueProviderMapping: mapping } of mappings) {
    await selectSyncProvider(prisma, mapping.sportLeagueId, mapping.id);
    await prisma.sportLeague.update({ where: { id: mapping.sportLeagueId }, data: { isActive: true } });
  }
}

/** Starts each linked event's synced slot when its event starts, as the events sync sets it (#2009). */
async function startSlotsAtEventStarts(prisma: ReturnType<typeof getPrisma>): Promise<void> {
  const slots = await prisma.sportEventSlot.findMany({
    where: { sportEvent: providerEventWhere(providerCode, { not: '' }), seasonSlot: { isTestData: false } },
    select: { sportLeagueSeasonCompetitionSlotId: true, sportEvent: { select: { startDate: true } } },
  });
  for (const slot of slots) {
    await dateSyncedSlot(prisma, slot.sportLeagueSeasonCompetitionSlotId, { startsAt: slot.sportEvent.startDate, endsAt: slot.sportEvent.startDate });
  }
}

/** The golf leagues the linked events are mapped under, as the sync tick names them. */
async function linkedEventsLeagues(prisma: ReturnType<typeof getPrisma>): Promise<SyncedLeagueRef[]> {
  const mappings = await prisma.sportEventProviderMapping.findMany({
    where: { provider: { code: ProviderCode.BALLDONTLIE }, sportEvent: { sportLeagueSeason: { sportLeague: { sport: { sport: Sport.GOLF } } } } },
    distinct: ['sportLeagueProviderMappingId'],
    select: { sportLeagueProviderMapping: { select: { id: true, sportLeagueId: true } } },
  });
  return mappings.map(({ sportLeagueProviderMapping: mapping }) => ({ sportLeagueId: mapping.sportLeagueId, sportLeagueProviderMappingId: mapping.id }));
}

/** The linked event's id here, which a Sync now names. */
async function linkedEventId(externalId: string): Promise<string> {
  return (await getPrisma().sportEvent.findFirstOrThrow({ where: providerEventWhere(providerCode, externalId), select: { id: true } })).id;
}

const SYNC_RUN_WAIT_MS = 10_000;

async function waitForProviderSyncRuns(ids: string[]) {
  const idOrder = new Map(ids.map((id, index) => [id, index]));
  const deadline = Date.now() + SYNC_RUN_WAIT_MS;
  while (Date.now() < deadline) {
    const rows = await getPrisma().providerSyncRun.findMany({
      where: { id: { in: ids } },
    });
    const terminalRows = rows.filter((row) => row.status === 'COMPLETED' || row.status === 'FAILED');
    if (rows.length === ids.length && terminalRows.length === ids.length) {
      const failedRun = rows.find((row) => row.status === 'FAILED');
      if (failedRun) {
        throw new Error(`Provider sync run ${failedRun.id} failed: ${JSON.stringify({ errorMessage: failedRun.errorMessage, details: failedRun.detailsJson })}`);
      }
      return rows.sort((left, right) => (idOrder.get(left.id) ?? 0) - (idOrder.get(right.id) ?? 0));
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  throw new Error(`Timed out waiting for provider sync runs: ${ids.join(', ')}`);
}

async function waitForScheduledProviderSyncRuns(providerIdToFind: string, expectedRunCount: number) {
  const deadline = Date.now() + SYNC_RUN_WAIT_MS;
  while (Date.now() < deadline) {
    const rows = await getPrisma().providerSyncRun.findMany({
      where: { providerId: providerIdToFind }, include: { sportEvent: { select: { providerMappings: { select: { externalId: true } } } } },
    });
    const scheduledRows = rows.filter((run) => run.trigger === 'SCHEDULE');
    const terminalRows = scheduledRows.filter((row) => row.status === 'COMPLETED' || row.status === 'FAILED');
    if (scheduledRows.length >= expectedRunCount && terminalRows.length >= expectedRunCount) {
      const failedRun = scheduledRows.find((row) => row.status === 'FAILED');
      if (failedRun) {
        throw new Error(`Scheduled provider sync run ${failedRun.id} failed: ${JSON.stringify({ errorMessage: failedRun.errorMessage, details: failedRun.detailsJson })}`);
      }
      return scheduledRows;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  throw new Error(`Timed out waiting for ${expectedRunCount} scheduled provider sync runs for ${providerIdToFind}`);
}

function providerPayloadPaths(detailsJson: unknown): string[] {
  const captures = readStoredSyncRunDetails(detailsJson)?.providerPayload?.raw ?? [];
  return captures.flatMap((capture) => (capture.path === undefined ? [] : [capture.path]));
}

async function findEventParticipantByExternalIds(input: {
  providerCode: ProviderCode;
  eventExternalId: string;
  participantExternalId: string;
}) {
  const prisma = getPrisma();
  const persistedEvent = await prisma.sportEvent.findFirstOrThrow({
    where: providerEventWhere(input.providerCode, input.eventExternalId),
  });
  // A feed id names one participant per sport league (#1853): the one in the event's league.
  const participantMapping = await prisma.sportLeagueParticipantProviderMapping.findUniqueOrThrow({
    where: {
      providerId_externalId_sportLeagueId_participantType: {
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        externalId: input.participantExternalId,
        sportLeagueId: persistedEvent.sportLeagueId,
        participantType: 'INDIVIDUAL',
      },
    },
  });

  return prisma.sportEventParticipant.findUniqueOrThrow({
    where: {
      sportEventId_participantId: {
        sportEventId: persistedEvent.id,
        participantId: participantMapping.participantId,
      },
    },
  });
}

async function loadSportEventParticipants(participantExternalIds: string[]) {
  const entries = await Promise.all(
    participantExternalIds.map(async (participantExternalId) => [
      participantExternalId,
      await findEventParticipantByExternalIds({
        providerCode,
        eventExternalId,
        participantExternalId,
      }),
    ] as const),
  );
  return new Map(entries);
}

function requiredSportEventParticipantId(
  participantsByExternalId: Map<string, Awaited<ReturnType<typeof findEventParticipantByExternalIds>>>,
  participantExternalId: string,
): string {
  const participant = participantsByExternalId.get(participantExternalId);
  if (!participant) {
    throw new Error(`Expected sport event participant for ${participantExternalId}`);
  }
  return participant.id;
}

async function createGolfLiveVerificationContests(input: {
  ownerUserId: string;
  sportEventId: string;
  directPicks: {
    leader: string[];
    chaser: string[];
  };
}) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const league = await prisma.league.create({
    data: {
      cupName: 'Test Cup', leagueCode: `GLE${suffix}`,
      name: `Golf Live E2E League ${suffix}`,
    },
  });
  await prisma.leagueMembership.create({
    data: {
      leagueId: league.id,
      userId: input.ownerUserId,
      role: 'COMMISSIONER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  });
  const [leaderSquad, chaserSquad] = await Promise.all([
    prisma.squad.create({
      data: {
        leagueId: league.id,
        createdBy: input.ownerUserId,
        name: `Live Leader ${suffix}`,
      },
    }),
    prisma.squad.create({
      data: {
        leagueId: league.id,
        createdBy: input.ownerUserId,
        name: `Live Chaser ${suffix}`,
      },
    }),
  ]);
  await prisma.squadMembership.create({
    data: {
      leagueId: league.id,
      squadId: leaderSquad.id,
      userId: input.ownerUserId,
      status: 'ACTIVE',
    },
  });

  const directContest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [input.sportEventId])),
      name: `Direct Golf Live E2E ${suffix}`,
      status: 'ACTIVE',
      contestType: 'TIERED',
    },
  });
  await createGolfLiveContestConfiguration(directContest.id);
  const directEntries = await createGolfLiveEntries({
    contestId: directContest.id,
    sportEventId: input.sportEventId,
    leaderSquadId: leaderSquad.id,
    chaserSquadId: chaserSquad.id,
    leaderPicks: input.directPicks.leader,
    chaserPicks: input.directPicks.chaser,
  });

  return { directContest, directEntries };
}

async function createGolfLiveContestConfiguration(contestId: string) {
  return getPrisma().contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(getPrisma(), { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      contestId,
      templateId: await contestTemplateId(getPrisma(), contestId),
      rulesConfigurationId: await newRulesConfigurationId(getPrisma(), {
        contestType: 'TIERED',
        picksPerTier: 1,
        countedScores: 2,
      }),
    },
  });
}

async function createGolfLiveEntries(input: {
  contestId: string;
  sportEventId: string;
  leaderSquadId: string;
  chaserSquadId: string;
  leaderPicks: string[];
  chaserPicks: string[];
}) {
  const prisma = getPrisma();
  const [leader, chaser] = await Promise.all([
    prisma.contestEntry.create({
      data: {
        contestId: input.contestId,
        squadId: input.leaderSquadId,
        entryNumber: 1,
        name: `Leader ${input.contestId.slice(0, 8)}`,
        slots: await entrySlotsCreate(prisma, input.contestId, { status: 'SUBMITTED', submittedAt: new Date() }),
      },
    }),
    prisma.contestEntry.create({
      data: {
        contestId: input.contestId,
        squadId: input.chaserSquadId,
        entryNumber: 2,
        name: `Chaser ${input.contestId.slice(0, 8)}`,
        slots: await entrySlotsCreate(prisma, input.contestId, { status: 'SUBMITTED', submittedAt: new Date() }),
      },
    }),
  ]);
  await Promise.all([
    ...input.leaderPicks.map((sportEventParticipantId) => createGolfLivePick(leader.id, sportEventParticipantId)),
    ...input.chaserPicks.map((sportEventParticipantId) => createGolfLivePick(chaser.id, sportEventParticipantId)),
  ]);

  return { leader, chaser };
}

async function createGolfLivePick(entryId: string, sportEventParticipantId: string) {
  return getPrisma().contestEntryPick.create({
    data: { entryId, sportEventParticipantId },
  });
}

/** The board as a viewer's next poll reads it, after scores the test wrote without a write that tells (#1435). */
async function readGolfLeaderboard(contestId: string, headers: Record<string, string>) {
  forgetKeptFields();
  await forgetKeptLeaderboard(getPrisma(), contestId);
  const response = await getApp().inject({
    method: 'GET',
    url: `/api/v1/contests/${contestId}/leaderboard`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return ContestLeaderboardResponseSchema.parse(response.json());
}

/** A picked golfer's event total against par, read from the field the picks point into. */
function fieldScore(leaderboard: ContestLeaderboardResponse, sportEventParticipantId: string) {
  return leaderboard.participants.find((participant) => participant.id === sportEventParticipantId)
    ?.standing?.golf?.eventScoreToPar ?? null;
}

beforeAll(async () => {
  await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE);
  integrationSetupComplete = true;
  mockProvider = await startMockContestFeedProvider({
    routes: {
      scenarioStoreOptions: {
        now: () => syncVerificationNow,
      },
    },
  });
});

afterEach(async () => {
  await cleanupTestData();
  await cleanupMockProviderImportData();
});

afterAll(async () => {
  if (!integrationSetupComplete) {
    return;
  }

  await cleanupTestData();
  await cleanupMockProviderImportData();
  await mockProvider.close();
  await teardownIntegrationTests();
});

describe('mock contest feed provider event-first verification', () => {
  it('serves event detail and feed endpoints with schedule and field data, and no longer serves a rankings, results or updates feed', async () => {
    const app = mockProvider.app;

    const eventListResponse = await app.inject({
      method: 'GET',
      url: '/v1/scenarios/golf-major-2026/events',
    });
    expect(eventListResponse.statusCode).toBe(200);
    expect(eventListResponse.json()).toMatchObject({
      scenarioId: 'golf-major-2026',
      events: expect.arrayContaining([
        expect.objectContaining({
          eventId: eventExternalId,
          releaseAt: expect.any(String),
          fieldLocksAt: expect.any(String),
          fieldStatus: expect.any(String),
          contestantCount: expect.any(Number),
        }),
      ]),
    });

    const detailResponse = await app.inject({
      method: 'GET',
      url: `/v1/scenarios/golf-major-2026/events/${eventExternalId}/detail`,
    });
    expect(detailResponse.statusCode).toBe(200);
    expect(detailResponse.json()).toMatchObject({
      scenarioId: 'golf-major-2026',
      sport: 'GOLF',
      season: expect.objectContaining({
        seasonId: expect.any(String),
        year: expect.any(Number),
      }),
      event: expect.objectContaining({
        eventId: eventExternalId,
        schedule: expect.objectContaining({
          startsAt: expect.any(String),
          releaseAt: expect.any(String),
          fieldLocksAt: expect.any(String),
        }),
        field: expect.objectContaining({
          asOf: expect.any(String),
          status: expect.any(String),
          contestants: expect.arrayContaining([
            expect.objectContaining({
              contestantId: expect.any(String),
              name: expect.any(String),
            }),
          ]),
        }),
        feeds: expect.objectContaining({
          odds: expect.objectContaining({
            asOf: expect.any(String),
            contestants: expect.any(Array),
          }),
          results: expect.objectContaining({
            asOf: expect.any(String),
            contestants: expect.any(Array),
          }),
        }),
      }),
    });

    // #125 — the rankings feed is retired, not demoted: no feed snapshot, no route.
    expect(detailResponse.json<{ event: { feeds: Record<string, unknown> } }>().event.feeds).not.toHaveProperty('rankings');
    const retiredRankingsResponse = await app.inject({
      method: 'GET',
      url: `/v1/scenarios/golf-major-2026/events/${eventExternalId}/rankings`,
    });
    expect(retiredRankingsResponse.statusCode).toBe(404);

    // #126 — the results snapshot and the updates and bare event routes are retired: final
    // standings come from the scores the live feed already delivered.
    for (const retiredPath of ['/results', '/updates', '']) {
      const retiredResponse = await app.inject({
        method: 'GET',
        url: `/v1/scenarios/golf-major-2026/events/${eventExternalId}${retiredPath}`,
      });
      expect(retiredResponse.statusCode).toBe(404);
    }
  });

  it('pool-master-rop.68.1.3 bridges the real mock provider into adapter ingestion persistence, each golfer\'s ranking taken from the field', async () => {
    const prisma = getPrisma();
    const adapter = new MockContestFeedAdapter(mockProvider.baseUrl);
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);

    const events = await adapter.getUpcomingEvents(Sport.GOLF, {
      from: new Date('2026-04-01T00:00:00.000Z'),
      to: new Date('2026-04-30T23:59:59.999Z'),
    });
    const mastersEvent = events.find((event) => event.externalId === eventExternalId);

    expect(mastersEvent).toBeDefined();

    const detail = await adapter.getEventDetails(eventExternalId);
    expect(detail).not.toBeNull();
    expect(detail?.participants.length).toBeGreaterThan(0);

    importedParticipantExternalIds = detail?.participants.map((participant) => participant.externalId) ?? [];

    // pool-master-rop.78.3 + pool-master-33l.8.8 — typed LiveScoreResult contract
    // per plans/117 §10.2, now driven through explicit mock live-state control.
    adapter.pinEventState(eventExternalId, 'live');
    const liveScores = await adapter.getLiveScores(eventExternalId);
    expect(liveScores.category).toBe('GOLF');
    expect(golfRoundsOf(liveScores).length).toBeGreaterThan(0);
    // Each round says how it ended as its Game side records it, null while it is being played.
    const firstRound = golfRoundsOf(liveScores)[0];
    expect(firstRound).toEqual(
      expect.objectContaining({
        participantExternalId: expect.any(String),
        round: expect.any(Number),
      }),
    );
    expect([null, 'FINISHED', 'DID_NOT_FINISH', 'DISQUALIFIED', 'DID_NOT_START']).toContain(firstRound.status);

    // plans/147 — sync updates the event linked to this provider event; it never creates one.
    const persistedEvent = await linkedProviderEvent(prisma, {
      providerCode: expectDefined(detail).providerCode,
      externalId: expectDefined(detail).externalId,
      name: ownEventName(expectDefined(detail)),
      startDate: expectDefined(detail).startDate,
    });

    const persistDetailResult = (await persistLinked(persistence, expectDefined(detail))).value;
    expect(persistDetailResult.eventsPersisted).toBe(1);
    expect(persistDetailResult.participantsPersisted).toBe(detail?.participants.length);
    expect(persistDetailResult.sportEventParticipantsPersisted).toBe(detail?.participants.length);

    await expect(persistLinked(persistence, expectDefined(detail)).then((result) => result.value)).resolves.toEqual({
      eventsPersisted: 1,
      participantsPersisted: detail?.participants.length,
      sportEventParticipantsPersisted: detail?.participants.length,
    });

    const participantMappings = await prisma.sportLeagueParticipantProviderMapping.findMany({
      where: {
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        externalId: {
          in: importedParticipantExternalIds,
        },
      },
      select: {
        participantId: true,
        externalId: true,
      },
    });
    expect(participantMappings.length).toBe(detail?.participants.length);

    const scottieMapping = participantMappings.find(
      (mapping) => mapping.externalId === 'golfer-01',
    );
    expect(scottieMapping).toBeDefined();
    const scottieEventParticipant = await prisma.sportEventParticipant.findUniqueOrThrow({
      where: {
        sportEventId_participantId: {
          sportEventId: persistedEvent.id,
          participantId: expectDefined(scottieMapping).participantId,
        },
      },
    });
    expect(scottieEventParticipant.ranking).toBe(1);
    expect(scottieEventParticipant.seedNumber).toBe(1);
    expect(scottieEventParticipant.oddsToWin?.toNumber()).toBeGreaterThan(0);
  });

  // #118 — an admin who links a tournament for scores only keeps its name, schedule, rounds and
  // status: the provider's field-detail sync loads the field and refreshes the field size only.
  it('loads the provider field into an event mapped to the provider without overwriting its admin-authored header, schedule or status', async () => {
    const prisma = getPrisma();
    const adapter = new MockContestFeedAdapter(mockProvider.baseUrl);
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const detail = await adapter.getEventDetails(eventExternalId);
    expect(detail).not.toBeNull();

    const adminStart = new Date('2026-04-08T13:30:00.000Z');
    const linked = await linkedProviderEvent(prisma, {
      providerCode,
      externalId: eventExternalId,
      name: 'Admin Spring Classic',
      startDate: adminStart,
    });
    await prisma.sportEvent.update({
      where: { id: linked.id },
      data: { venue: 'Admin Links' },
    });
    expect(expectDefined(detail).startDate.toISOString()).not.toBe(adminStart.toISOString());
    expect(expectDefined(detail).name).not.toBe('Admin Spring Classic');

    const result = (await persistLinked(persistence, expectDefined(detail))).value;

    expect(result.sportEventParticipantsPersisted).toBe(expectDefined(detail).participants.length);
    const after = await prisma.sportEvent.findUniqueOrThrow({ where: { id: linked.id } });
    expect(after).toMatchObject({
      name: 'Admin Spring Classic',
      venue: 'Admin Links',
      startDate: adminStart,
      status: linked.status,
    });
    await expect(prisma.sportEventParticipant.count({ where: { sportEventId: linked.id } }))
      .resolves.toBe(expectDefined(detail).participants.length);
  });

  it('pool-master-rop.68.1.7 verifies manual and scheduled Golf event sync workflow with scoped payload diagnostics, and no schedule sync', async () => {
    const prisma = getPrisma();
    const provider = new MockContestFeedAdapter(mockProvider.baseUrl);
    const registry = new ProviderRegistry();
    registry.register(provider);
    // The field sync's write as the app runs it: in its one unit of work, under the event's lock (#3061, #3501).
    const fieldWrite = integrationEventDetailWrite();
    const syncRunLedger = new ProviderSyncRunLedger(new PrismaProviderSyncRunRepository(getAppPrisma()), () => new Date());
    const configReader = {
      getConfig: async () => syncVerificationConfig,
    };
    const eventSyncJobs = integrationEventSyncJobs(registry, {
      onEventDetail: (detail, scope) => fieldWrite.write(detail, scope),
      onLiveScores: async () => emptyLiveScorePersistenceResult(),
    }, { schedule: configReader });
    const dueWork = new PrismaSyncDueWorkReader(getAppPrisma());
    const rootAdmin = await createTestUser({
      displayName: 'Golf Sync Verification Root Admin',
      isRootAdmin: true,
    });
    const backgroundJobs = integrationBackgroundJobs();
    const providerService = new IngestionService({
      years: integrationAdapters().championshipYears,
      now: () => new Date(),
      registry,
      sportEvents: new PrismaSportEventRepository(getAppPrisma()),
      syncRuns: new PrismaProviderSyncRunRepository(getAppPrisma()),
      sportLeagues: new PrismaSportLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
      providerSettings: providerRowsReading([]),
      webhooks: { isOn: () => false, isSecretSet: () => false },
      jobHistory: new PrismaBackgroundJobRepository(getAppPrisma(), dueRowClaimsOver(getAppPrisma())),
      syncRunLedger,
      jobs: backgroundJobs.queue,
    });
    const runner = backgroundJobs.runWith({
      SYNC_EVENT_FIELD: { fetch: (payload, context) => eventSyncJobs.fetchField(payload, context) },
      // The tick also checks the provider's findings, which are not this test's (#2921).
      CHECK_PROVIDER_FINDINGS: () => Promise.resolve(DISCARD_BACKGROUND_JOB),
    });
    const syncTick = runnableSweep((sweeps) => new SyncTick({ sweeps,
      unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK),
      sportLeagues: new PrismaSportLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
      dueWork,
      jobHistory: new PrismaBackgroundJobRepository(getAppPrisma(), dueRowClaimsOver(getAppPrisma())),
      jobs: backgroundJobs.queue,
      registry,
      // The tick here queues only fields: the leagues' events sync is not this test's.
      schedule: { getConfig: async () => ({ ...syncVerificationConfig, EVENTS: { ...syncVerificationConfig.EVENTS, enabled: false } }) },
      notifiedProviderCadence: () => Promise.resolve(new Map()),
      jobLock: heldHere(),
      now: () => syncVerificationNow,
    }));

    const linked = await linkProviderGolfEvents(new Date('2026-04-01T00:00:00.000Z'), new Date('2026-06-30T23:59:59.999Z'));
    expect(linked).toBeGreaterThan(0);
    // The field sync reads only synced leagues' events (#2086): the linked events' leagues are
    // synced from the provider league their events are mapped under.
    await syncLinkedEventsLeagues(prisma);
    await startSlotsAtEventStarts(prisma);

    // The field the tick syncs is the next slot's, the one event starting first after now.
    const nextSlots = await dueWork.findNextSlots({ leagues: await linkedEventsLeagues(prisma), now: syncVerificationNow });
    expect(fieldWindowEventIds(nextSlots, syncVerificationNow)).toEqual([await linkedEventId('golf-genesis-scottish-open-2026')]);

    const manualField = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.FIELD], rootAdmin.user.id, rootAdmin.user.email));
    const firstFieldRuns = await waitForProviderSyncRuns(manualField.syncRuns.map((run) => run.id));
    expect(firstFieldRuns[0].detailsJson).toEqual(expect.objectContaining({
      writeDiagnostics: expect.objectContaining({
        rows: expect.arrayContaining([
          expect.objectContaining({
            entityType: 'SportEventParticipant',
            externalId: eventExternalId,
            participantExternalId: 'golfer-01',
          }),
        ]),
      }),
    }));

    const manualFieldRefresh = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.FIELD], rootAdmin.user.id, rootAdmin.user.email));
    const fieldRuns = await waitForProviderSyncRuns(manualFieldRefresh.syncRuns.map((run) => run.id));
    expect(fieldRuns[0]).toMatchObject({ kind: 'FIELD', changedCount: 0 });
    expect(fieldRuns[0].detailsJson).toEqual(expect.objectContaining({
      jobPayload: expect.objectContaining({ status: 'COMPLETED' }),
      // A refresh of an unchanged field counts all 80 golfers and stores none of their rows (#1174).
      writeDiagnostics: {
        summary: { total: 80, unchanged: 80, created: 0, updated: 0, deleted: 0 },
        rows: [],
      },
    }));

    await viaSweep(() => asJobUnit(() => syncTick.tick()));
    await runner.drain();
    const scheduledRuns = await waitForScheduledProviderSyncRuns(BALLDONTLIE_TEST_PROVIDER_ID, 1);

    const scottieEventParticipant = await findEventParticipantByExternalIds({
      providerCode,
      eventExternalId,
      participantExternalId: 'golfer-01',
    });
    expect(scottieEventParticipant.ranking).toBe(1);
    expect(scottieEventParticipant.oddsToWin?.toNumber()).toBeGreaterThan(0);
    const scheduledScottieEventParticipant = await findEventParticipantByExternalIds({
      providerCode,
      eventExternalId: 'golf-genesis-scottish-open-2026',
      participantExternalId: 'golfer-01',
    });
    expect(scheduledScottieEventParticipant.ranking).toBe(1);
    expect(scheduledScottieEventParticipant.oddsToWin?.toNumber()).toBeGreaterThan(0);

    expect(scheduledRuns.flatMap((run) => run.sportEvent?.providerMappings.map((mapping) => mapping.externalId) ?? []).filter((id): id is string => Boolean(id))).toEqual([
      'golf-genesis-scottish-open-2026',
    ]);
    expect(scheduledRuns.map((run) => run.kind)).toEqual(['FIELD']);

    const scheduledPayloadPaths = scheduledRuns
      .flatMap((run) => providerPayloadPaths(run.detailsJson));
    expect(scheduledPayloadPaths).toEqual(expect.arrayContaining([
      '/v1/scenarios',
      '/v1/scenarios/golf-major-2026/events',
      '/v1/scenarios/golf-major-2026/events/golf-genesis-scottish-open-2026/detail',
    ]));

    const persistedProviderEvents = await prisma.sportEvent.findMany({
      where: providerEventWhere(providerCode, { not: '' }),
      select: { sportLeagueSeason: { select: { sportLeague: { select: { sport: { select: { sport: true } } } } } } },
    });
    expect([...new Set(persistedProviderEvents.map((row) => row.sportLeagueSeason.sportLeague.sport.sport))]).toEqual(['GOLF']);
    // #205 — each run carries the job it executed (`jobPayload`); the separate job table is gone.
    expect(scheduledRuns.map((run) => readStoredSyncRunDetails(run.detailsJson)?.jobPayload)).toEqual([
      expect.objectContaining({ jobType: 'EVENT_PARTICIPANTS_SYNC' }),
    ]);
  });

  it('pool-master-eux.8: verifies Golf live scoring through leaderboard movement and completed settlement', async () => {
    const prisma = getPrisma();
    const provider = new MockContestFeedAdapter(mockProvider.baseUrl);
    const registry = new ProviderRegistry();
    registry.register(provider);
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    // One queue and one runner over the job table, as the app has: two runners here would each
    // claim the other's jobs and fail them as unexpected.
    const backgroundJobs = integrationBackgroundJobs();
    const domainEvents = testDomainEvents({ queue: backgroundJobs.queue });
    const eventLifecycleService = createEventLifecycleService(integrationAdapters(), { now: () => new Date(),
      domainEvents,
      contestSettlement: settlement,
      jobs: backgroundJobs.queue,
      findings: integrationSyncFindings(),
      goLiveJobs: backgroundJobs.queue,
    });
    // The field sync's write as the app runs it: in its one unit of work, under the event's lock (#3061, #3501).
    const fieldWrite = integrationEventDetailWrite();
    const syncRunLedger = new ProviderSyncRunLedger(new PrismaProviderSyncRunRepository(getAppPrisma()), () => new Date());
    const eventSyncJobs = integrationEventSyncJobs(registry, {
      onEventDetail: (detail, scope) => fieldWrite.write(detail, scope),
      onLiveScores: async (result, scope) =>
        viaJobHandler(() => publishLiveScoreUpdate(result, { sportEventId: scope.sportEventId }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: scope.providerCode, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() })),
    });
    const rootAdmin = await createTestUser({
      displayName: 'Golf Live E2E Root Admin',
      isRootAdmin: true,
    });
    let syncClock: Date | null = null;
    const providerService = new IngestionService({
      years: integrationAdapters().championshipYears,
      // The test's clock: now, until the rerun below moves it to just after the event's end.
      now: () => syncClock ?? new Date(),
      registry,
      sportEvents: new PrismaSportEventRepository(getAppPrisma()),
      syncRuns: new PrismaProviderSyncRunRepository(getAppPrisma()),
      sportLeagues: new PrismaSportLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
      providerSettings: providerRowsReading([]),
      webhooks: { isOn: () => false, isSecretSet: () => false },
      jobHistory: new PrismaBackgroundJobRepository(getAppPrisma(), dueRowClaimsOver(getAppPrisma())),
      syncRunLedger,
      jobs: backgroundJobs.queue,
    });
    // Completing the event's slot queues the jobs that settle its contests (18.A); this runs them.
    const settleRunner = backgroundJobs.runWith({
      SYNC_EVENT_FIELD: { fetch: (payload, context) => eventSyncJobs.fetchField(payload, context) },
      SYNC_EVENT_SCORES: { fetch: (payload, context) => eventSyncJobs.fetchScores(payload, context) },
      SETTLE_SLOT_CONTESTS: (payload) => eventLifecycleService.settleSlotContests(payload),
      SETTLE_CONTEST: settleContestJobHandler(settlement),
    });

    await linkProviderGolfEvents(new Date('2026-04-01T00:00:00.000Z'), new Date('2026-06-30T23:59:59.999Z'));
    // A Sync now runs on an event of a synced league (#2009): its league's provider has the id.
    await syncLinkedEventsLeagues(prisma);

    provider.pinEventState(eventExternalId, 'locked');
    const field = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.FIELD], rootAdmin.user.id, rootAdmin.user.email));
    await waitForProviderSyncRuns(field.syncRuns.map((run) => run.id));

    const event = await prisma.sportEvent.findFirstOrThrow({
      where: providerEventWhere(providerCode, eventExternalId),
    });
    const selectedParticipants = await loadSportEventParticipants([
      'golfer-01',
      'golfer-02',
      'golfer-03',
      'golfer-04',
      'golfer-05',
      'golfer-06',
    ]);
    const golfer01SportEventParticipantId = requiredSportEventParticipantId(selectedParticipants, 'golfer-01');
    const golfer02SportEventParticipantId = requiredSportEventParticipantId(selectedParticipants, 'golfer-02');
    const golfer03SportEventParticipantId = requiredSportEventParticipantId(selectedParticipants, 'golfer-03');
    const golfer04SportEventParticipantId = requiredSportEventParticipantId(selectedParticipants, 'golfer-04');
    const golfer05SportEventParticipantId = requiredSportEventParticipantId(selectedParticipants, 'golfer-05');
    const golfer06SportEventParticipantId = requiredSportEventParticipantId(selectedParticipants, 'golfer-06');
    const { directContest, directEntries } =
      await createGolfLiveVerificationContests({
        ownerUserId: rootAdmin.user.id,
        sportEventId: event.id,
        directPicks: {
          leader: [
            golfer01SportEventParticipantId,
            golfer02SportEventParticipantId,
            golfer05SportEventParticipantId,
          ],
          chaser: [
            golfer03SportEventParticipantId,
            golfer04SportEventParticipantId,
            golfer06SportEventParticipantId,
          ],
        },
      });

    const beforeLive = await readGolfLeaderboard(directContest.id, rootAdmin.headers);
    // Nobody has a score, so the live board stands level and every entry reads the level score (#2632).
    expect(beforeLive.standsLevel).toBe(true);
    expect(beforeLive.entries.every((entry) => entry.totalScoreText === 'E')).toBe(true);
    expect(beforeLive.entries.every((entry) => entry.picks.every((pick) => pick.golf?.scoreToParText === null))).toBe(true);

    // Live scores are accepted only while the event is in progress, and the provider never
    // moves its status (#435): the admin starts it.
    await viaRootAdminWriteRoute(() => eventLifecycleService.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: 'IN_PROGRESS',
      actor: { type: 'ROOT_ADMIN' },
    }));

    provider.pinEventState(eventExternalId, 'golf-r2-complete');
    const r2Complete = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.SCORES], rootAdmin.user.id, rootAdmin.user.email));
    await waitForProviderSyncRuns(r2Complete.syncRuns.map((run) => run.id));

    const leaderboardAfterR2 = await readGolfLeaderboard(directContest.id, rootAdmin.headers);
    const leaderAfterR2 = leaderboardAfterR2.entries.find((entry) => entry.entryId === directEntries.leader.id);
    expect(scoreOfText(leaderAfterR2?.totalScoreText)).not.toBeNull();
    expect(leaderAfterR2?.picks.filter((pick) => pick.golf?.scoreToParText !== null)).toHaveLength(3);
    expect(leaderboardAfterR2.countingRule.count).toBe(2);
    expect(leaderAfterR2?.picks.filter((pick) => !pick.isDropped)).toHaveLength(2);
    expect(leaderAfterR2?.picks.filter((pick) => pick.isDropped)).toHaveLength(1);
    const golfer01AfterR2 = fieldScore(leaderboardAfterR2, golfer01SportEventParticipantId);
    expect(golfer01AfterR2).not.toBeNull();
    await expect(prisma.contestEntryStanding.count({
      where: { contestId: { in: [directContest.id] } },
    })).resolves.toBe(0);
    await expect(prisma.contest.findMany({
      where: { id: { in: [directContest.id] } },
      select: { status: true },
    })).resolves.toEqual([
      { status: 'ACTIVE' },
    ]);

    provider.pinEventState(eventExternalId, 'golf-correction');
    const corrected = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.SCORES], rootAdmin.user.id, rootAdmin.user.email));
    await waitForProviderSyncRuns(corrected.syncRuns.map((run) => run.id));

    const leaderboardAfterCorrection = await readGolfLeaderboard(directContest.id, rootAdmin.headers);
    const leaderAfterCorrection = leaderboardAfterCorrection.entries.find((entry) => entry.entryId === directEntries.leader.id);
    const golfer01AfterCorrection = fieldScore(leaderboardAfterCorrection, golfer01SportEventParticipantId);
    expect(golfer01AfterCorrection).toBe((golfer01AfterR2 ?? 0) - 2);
    expect(leaderAfterCorrection?.picks.filter((pick) => !pick.isDropped)).toHaveLength(2);
    expect(leaderAfterCorrection?.picks.filter((pick) => pick.isDropped)).toHaveLength(1);

    provider.pinEventState(eventExternalId, 'golf-completed');
    const finalLive = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.SCORES], rootAdmin.user.id, rootAdmin.user.email));
    await waitForProviderSyncRuns(finalLive.syncRuns.map((run) => run.id));
    await expect(prisma.contestEntryStanding.count({
      where: { contestId: { in: [directContest.id] } },
    })).resolves.toBe(0);

    // A root admin completes the event's slot, and the slot finishing settles its contests (18.A).
    await finishEventSlots({ sportEventId: event.id, actorUserId: rootAdmin.user.id, eventLifecycle: eventLifecycleService, domainEvents });
    await settleRunner.drain();

    await expect(prisma.sportEvent.findFirstOrThrow({
      where: providerEventWhere(providerCode, eventExternalId),
      select: { status: true },
    })).resolves.toEqual({ status: 'COMPLETED' });
    await expect(prisma.contest.findMany({
      where: { id: { in: [directContest.id] } },
      select: { id: true, status: true },
      orderBy: { id: 'asc' },
    })).resolves.toEqual([
      expect.objectContaining({ status: 'COMPLETED' }),
    ]);
    await expect(prisma.contestEntryStanding.count({
      where: {
        contestEntryId: {
          in: [
            directEntries.leader.id,
            directEntries.chaser.id,
          ],
        },
      },
    })).resolves.toBe(2);
    // #261 — this and the check after the rerun asserted one `contest.completed` event. The
    // outcome it stood for, asserted directly: the contest is settled exactly once, so the
    // rerun below leaves the contest and its standings untouched. `updatedAt` and `settledAt`
    // (when the settle ran, #2690) are the witnesses.
    const readSettlement = async () => ({
      contest: await prisma.contest.findUniqueOrThrow({
        where: { id: directContest.id },
        select: { status: true, endsAt: true },
      }),
      standings: await prisma.contestEntryStanding.findMany({
        where: { contestEntryId: { in: [directEntries.leader.id, directEntries.chaser.id] } },
        select: { contestEntryId: true, settledAt: true, updatedAt: true },
        orderBy: { contestEntryId: 'asc' },
      }),
    });
    const settledOnce = await readSettlement();

    // A finished event's Games are no longer due, so the tick syncs its scores no more.
    const completedLiveCandidates = await new PrismaSyncDueWorkReader(getAppPrisma()).findLiveEvents({
      leagues: await linkedEventsLeagues(prisma),
      now: new Date('2026-05-31T23:00:00.000Z'),
    });
    expect(completedLiveCandidates.map((live) => live.sportEventId)).not.toContain(event.id);

    provider.pinEventState(eventExternalId, 'golf-completed');
    // The feed's tournament is dated in the past: the rerun comes an hour after the event's end, inside
    // its provider's correction window, as a correction from the feed would.
    const { endDate } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: await linkedEventId(eventExternalId) }, select: { endDate: true } });
    syncClock = new Date(expectDefined(endDate, 'end').getTime() + 60 * 60_000);
    const rerunCompletedDetail = await viaAdmin(rootAdmin.user.id)(async () => providerService.syncSportEvent(await linkedEventId(eventExternalId), [ProviderSyncKind.FIELD], rootAdmin.user.id, rootAdmin.user.email));
    await waitForProviderSyncRuns(rerunCompletedDetail.syncRuns.map((run) => run.id));
    await expect(prisma.contestEntryStanding.count({
      where: {
        contestEntryId: {
          in: [
            directEntries.leader.id,
            directEntries.chaser.id,
          ],
        },
      },
    })).resolves.toBe(2);
    await expect(readSettlement()).resolves.toEqual(settledOnce);
  });

  it('an admin-linked event has no field and the provider schedule is never pulled until an event field sync loads contest-ready event detail', async () => {
    const prisma = getPrisma();
    const provider = new MockContestFeedAdapter(mockProvider.baseUrl);
    const registry = new ProviderRegistry();
    const getUpcomingEventsSpy = jest.spyOn(provider, 'getUpcomingEvents');
    const getEventDetailsSpy = jest.spyOn(provider, 'getEventDetails');
    registry.register(provider);

    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const feeds = new EventFeedSync(registry, {
      onEventDetail: (detail, scope) => persistence.persistEventDetailWithDiagnostics(detail, scope),
      onLiveScores: async () => emptyLiveScorePersistenceResult(),
    }, () => new Date());

    await linkProviderGolfEvents(new Date('2026-04-01T00:00:00.000Z'), new Date('2026-04-30T23:59:59.999Z'));

    const linkedEvent = await prisma.sportEvent.findFirstOrThrow({
      where: providerEventWhere(providerCode, eventExternalId),
    });
    await expect(prisma.sportEventParticipant.count({
      where: {
        sportEventId: linkedEvent.id,
      },
    })).resolves.toBe(0);

    // #205 deleted the one-off re-ingest; the event field sync (`submitEventSync`) is how an
    // event's field is loaded on demand.
    // The tournament is read by its own id under its league, whose provider row is switched on.
    const ownIdScope = feedScope('pga', null);
    const [fieldJob] = await runEventFeeds(feeds, {
      sport: Sport.GOLF,
      providerCode: ProviderCode.BALLDONTLIE,
      eventId: eventExternalId,
      sportEventId: linkedEvent.id,
      scope: ownIdScope,
      kinds: ['FIELD'],
    }, integrationJobUnitOfWork());

    expect(fieldJob.status).toBe('COMPLETED');
    expect(getEventDetailsSpy).toHaveBeenCalledWith(eventExternalId, ownIdScope);
    expect(getUpcomingEventsSpy).not.toHaveBeenCalled();

    const hydratedEventParticipantCount = await prisma.sportEventParticipant.count({
      where: {
        sportEventId: linkedEvent.id,
      },
    });
    expect(hydratedEventParticipantCount).toBeGreaterThan(0);
  });
});
