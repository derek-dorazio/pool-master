import { syncRunOutcome } from '../../support/sync-run-payload';
import { JobStartedAs } from '@poolmaster/shared/domain';
import { SCHEDULED_SCORES_RUN } from '../../support/sync-run-fixtures';
import { expect } from '@jest/globals';
import {
  IngestionService,
  type IngestionServiceDependencies,
} from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import type { ProviderSyncRunRepository } from '../../../packages/shared/db';
import { ProviderCode, Sport, SportEventStatus, type ProviderSettings } from '../../../packages/shared/domain';
import { fakeSportEventRepo } from '../../support/repo-fakes';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { fakeLogger } from '../../support/fake-logger';
import { testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { buildSportEvent } from '../../factories';
import { balldontlieTestProvider, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { inMemorySyncRuns, type InMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';

import { providerRowsReading } from '../../support/provider-rows-reading';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';

/** A second Provider code, for a registry running two providers. */
const OTHER_PROVIDER = 'OTHER_FEED' as ProviderCode;

// The root-admin reads over ingestion (provider list, sync-run history)
// and the manual sync submission's refusals.

/** The provider settings store over these Provider rows. */
function settingsOf(...rows: ProviderSettings[]): IngestionServiceDependencies['providerSettings'] {
  return providerRowsReading(rows);
}

function syncRuns(overrides: Partial<ProviderSyncRunRepository> = {}): InMemorySyncRuns {
  return Object.assign(inMemorySyncRuns(), overrides);
}

/** The service as the app builds it, with a real job queue over in-memory tables. */
function service(
  deps: Partial<Omit<IngestionServiceDependencies, 'syncRuns'>> & Pick<IngestionServiceDependencies, 'registry'> & { syncRuns?: InMemorySyncRuns },
) {
  const runs = deps.syncRuns ?? syncRuns();
  const jobs = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: runs.jobs, currentStart: testCurrentJobStart });
  return new IngestionService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    now: () => new Date(),
    sportEvents: fakeSportEventRepo(),
    sportLeagues: { countSyncedByProvider: () => Promise.resolve(new Map()), findEventsProviderCodes: () => Promise.resolve(new Map()) },
    providerSettings: providerRowsReading([]),
    webhooks: { isOn: () => false, isSecretSet: () => false },
    jobHistory: { countByScope: () => Promise.resolve([]) },
    logger: fakeLogger(),
    syncRunLedger: new ProviderSyncRunLedger(runs, syncWriteDispositionDefinitions, () => new Date()),
    syncNowJobs: jobs.as(JobStartedAs.OWN_REQUEST),
    ...deps,
    syncRuns: runs,
  });
}

describe('IngestionService.listProviders', () => {
  it('lists a provider that has a row with its event activity, and no health while none of its runs has finished', async () => {
    const lastChangedAt = new Date('2026-05-30T09:00:00.000Z');
    const sportEvents = fakeSportEventRepo({
      summarizeByProviders: jest.fn().mockResolvedValue(new Map([[ProviderCode.BALLDONTLIE, { activeEventCount: 3, lastChangedAt }]])),
    });

    const { providers } = await service({ registry: registryWith(null), providerSettings: settingsOf(balldontlieTestProvider()), sportEvents }).listProviders();

    expect(providers).toEqual([
      expect.objectContaining({
        providerCode: ProviderCode.BALLDONTLIE, status: null, errorRate: null, lastEventAt: lastChangedAt, activeEventCount: 3,
      }),
    ]);
  });

  it('reads a provider\'s health from its sync runs of the last hour: DEGRADED with the failed share when some failed, ignoring older and unfinished runs, and calling the provider never', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-05-30T12:00:00.000Z'));
    try {
      const provider = fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE });
      const runs = syncRuns();
      const run = (status: 'COMPLETED' | 'FAILED' | 'IN_PROGRESS', createdAt: string) => runs.seed({
        ...SCHEDULED_SCORES_RUN, providerCode: ProviderCode.BALLDONTLIE, status,
        startedAt: null, completedAt: null, ...syncRunOutcome(), createdAt: new Date(createdAt),
      });
      await run('COMPLETED', '2026-05-30T11:30:00.000Z');
      await run('COMPLETED', '2026-05-30T11:40:00.000Z');
      await run('FAILED', '2026-05-30T11:50:00.000Z');
      await run('IN_PROGRESS', '2026-05-30T11:55:00.000Z');
      await run('FAILED', '2026-05-30T10:00:00.000Z');

      const { providers: [summary] } = await service({
        registry: registryWith(provider),
        providerSettings: settingsOf(balldontlieTestProvider()),
        syncRuns: runs,
      }).listProviders();

      expect(summary).toMatchObject({ providerCode: ProviderCode.BALLDONTLIE, status: 'DEGRADED', errorRate: 1 / 3 });
      expect(summary).not.toHaveProperty('latencyMs');
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a provider as HEALTHY when none of its runs of the hour failed, DOWN when all did, and unknown (null) when none finished', async () => {
    const provider = fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE });
    const health = async (counts: { finished: number; failed: number } | null) => {
      const runs = syncRuns({
        countFinishedByProvider: jest.fn().mockResolvedValue(counts === null ? [] : [{ providerId: balldontlieTestProvider().id, ...counts }]),
      });
      const { providers: [summary] } = await service({ registry: registryWith(provider), providerSettings: settingsOf(balldontlieTestProvider()), syncRuns: runs }).listProviders();
      return { status: summary.status, errorRate: summary.errorRate };
    };

    await expect(health({ finished: 4, failed: 0 })).resolves.toEqual({ status: 'HEALTHY', errorRate: 0 });
    await expect(health({ finished: 2, failed: 2 })).resolves.toEqual({ status: 'DOWN', errorRate: 1 });
    await expect(health(null)).resolves.toEqual({ status: null, errorRate: null });
  });

  it('counts how many providers are up: one that is HEALTHY, never one partly failing, down or with no finished run', async () => {
    const counted = async (...counts: { providerId: string; finished: number; failed: number }[]) => (await service({
      registry: registryWith(null),
      providerSettings: settingsOf(balldontlieTestProvider(), poolmasterTestProvider()),
      syncRuns: syncRuns({ countFinishedByProvider: jest.fn().mockResolvedValue(counts) }),
    }).listProviders()).healthyProviderCount;
    const healthy = { providerId: balldontlieTestProvider().id, finished: 4, failed: 0 };
    const other = poolmasterTestProvider().id;

    await expect(counted(healthy, { providerId: other, finished: 3, failed: 0 })).resolves.toBe(2);
    await expect(counted(healthy, { providerId: other, finished: 3, failed: 1 })).resolves.toBe(1);
    await expect(counted(healthy, { providerId: other, finished: 3, failed: 3 })).resolves.toBe(1);
    await expect(counted(healthy)).resolves.toBe(1);
    await expect(counted()).resolves.toBe(0);
  });

  it('shows a null last-event time for a provider none of whose events changed', async () => {
    const { providers: [summary] } = await service({ registry: registryWith(fakeSportDataProvider()), providerSettings: settingsOf(balldontlieTestProvider()) }).listProviders();

    expect(summary).toMatchObject({ providerCode: ProviderCode.BALLDONTLIE, lastEventAt: null });
  });

  it('lists every provider that has a row, each once, in name order, and none for an adapter built here that has no row', async () => {
    const { providers } = await service({
      registry: registryWith(
        fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }),
        fakeSportDataProvider({ providerCode: OTHER_PROVIDER }),
      ),
      providerSettings: settingsOf(poolmasterTestProvider(), balldontlieTestProvider()),
    }).listProviders();

    expect(providers.map((summary) => summary.providerCode)).toEqual([ProviderCode.BALLDONTLIE, ProviderCode.POOLMASTER]);
  });

  it('shows each provider\'s request rate, whether its webhooks are on, and how many active sport leagues its sync creates', async () => {
    const registry = registryWith(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }));
    const countSyncedByProvider = jest.fn().mockResolvedValue(new Map([[ProviderCode.BALLDONTLIE, 2]]));

    const { providers } = await service({
      registry,
      sportLeagues: { countSyncedByProvider, findEventsProviderCodes: async () => new Map() },
      providerSettings: settingsOf(balldontlieTestProvider({}, { requestsPerMinute: 600 }), poolmasterTestProvider()),
      webhooks: { isOn: (row) => row.code === ProviderCode.BALLDONTLIE, isSecretSet: () => true },
    }).listProviders();

    expect(countSyncedByProvider).toHaveBeenCalledTimes(1);
    expect(providers).toEqual([
      expect.objectContaining({ providerCode: ProviderCode.BALLDONTLIE, requestsPerMinute: 600, webhooksEnabled: true, syncedSportLeagueCount: 2 }),
      expect.objectContaining({ providerCode: ProviderCode.POOLMASTER, requestsPerMinute: null, webhooksEnabled: false, syncedSportLeagueCount: 0 }),
    ]);
  });

  it('lists a provider that has a row but is not running here, as when its key is not set, with no status and its row\'s settings', async () => {
    const { providers: [summary] } = await service({
      registry: registryWith(null),
      providerSettings: settingsOf(balldontlieTestProvider({}, { requestsPerMinute: 5 })),
      webhooks: { isOn: () => false, isSecretSet: () => false },
    }).listProviders();

    expect(summary).toMatchObject({
      providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', status: null, requestsPerMinute: 5, webhooksEnabled: false,
      settings: { code: 'BALLDONTLIE', connection: { requestsPerMinute: 5 }, webhooksEnabled: true, webhookSecretSet: false },
    });
  });

  it('shows a provider\'s webhooks off while its row switches them on but its signing secret is not set', async () => {
    const isOn = jest.fn().mockReturnValue(false);
    const { providers: [summary] } = await service({
      registry: registryWith(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE })),
      providerSettings: settingsOf(balldontlieTestProvider({ webhooksEnabled: true })),
      webhooks: { isOn, isSecretSet: () => false },
    }).listProviders();

    expect(isOn).toHaveBeenCalledWith(expect.objectContaining({ code: 'BALLDONTLIE', webhooksEnabled: true }));
    expect(summary).toMatchObject({ webhooksEnabled: false, settings: { webhooksEnabled: true, webhookSecretSet: false } });
  });

  it('counts each provider\'s rate-limited jobs of the last 24 hours: league jobs by the league\'s sync provider, event jobs by the event\'s provider', async () => {
    const registry = registryWith(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }));
    const findEventsProviderCodes = jest.fn().mockResolvedValue(new Map([['nba', ProviderCode.BALLDONTLIE]]));
    const countByScope = jest.fn().mockResolvedValue([
      { sportLeagueId: 'nba', sportEventId: null, count: 2 },
      // An event's job names its league too; it counts for the event's provider, so its league is not asked about.
      { sportLeagueId: 'pga', sportEventId: 'event-bdl', count: 3 },
      { sportLeagueId: null, sportEventId: 'event-mock', count: 1 },
      // Neither scope, an unsynced league and an event no longer there count for no provider.
      { sportLeagueId: null, sportEventId: null, count: 7 },
      { sportLeagueId: 'unsynced-league', sportEventId: null, count: 5 },
      { sportLeagueId: null, sportEventId: 'event-deleted', count: 4 },
    ]);
    const findLinks = jest.fn().mockResolvedValue([
      { id: 'event-bdl', name: 'Masters', sportLeagueId: 'pga', providerCode: ProviderCode.BALLDONTLIE },
      { id: 'event-mock', name: 'Mock Open', sportLeagueId: 'pga', providerCode: ProviderCode.POOLMASTER },
    ]);

    const { providers } = await service({
      registry,
      providerSettings: settingsOf(balldontlieTestProvider(), poolmasterTestProvider()),
      sportEvents: fakeSportEventRepo({ findLinks }),
      sportLeagues: { countSyncedByProvider: async () => new Map(), findEventsProviderCodes },
      jobHistory: { countByScope },
      now: () => new Date('2026-11-19T12:00:00.000Z'),
    }).listProviders();

    expect(countByScope).toHaveBeenCalledWith({ errorType: 'RATE_LIMITED', since: new Date('2026-11-18T12:00:00.000Z') });
    expect(findLinks).toHaveBeenCalledWith(['event-bdl', 'event-mock', 'event-deleted']);
    expect(findEventsProviderCodes).toHaveBeenCalledWith(['nba', 'unsynced-league']);
    expect(providers).toEqual([
      expect.objectContaining({ providerCode: ProviderCode.BALLDONTLIE, rateLimitedJobsLast24h: 5 }),
      expect.objectContaining({ providerCode: ProviderCode.POOLMASTER, rateLimitedJobsLast24h: 1 }),
    ]);
  });
});

describe('IngestionService.getSyncRun', () => {
  it('returns one run with its detailed diagnostics, read by its id', async () => {
    const run = {
      id: 'run-1', providerId: 'mock', sport: Sport.GOLF, eventId: 'event-1', status: 'COMPLETED' as const,
      startedAt: null, completedAt: null, createdAt: new Date('2026-05-30T12:00:00.000Z'),
      ...syncRunOutcome(), details: { jobPayload: { recordsProcessed: 3 } },
    };
    const runs = syncRuns({ findById: jest.fn().mockResolvedValue(run) });

    await expect(service({ registry: registryWith(null), syncRuns: runs }).getSyncRun('run-1')).resolves.toBe(run);
    expect(runs.findById).toHaveBeenCalledWith('run-1');
  });

  it('refuses a run that does not exist with SYNC_RUN_NOT_FOUND', async () => {
    const runs = syncRuns();

    await expect(service({ registry: registryWith(null), syncRuns: runs }).getSyncRun('missing'))
      .rejects.toMatchObject({ code: 'SYNC_RUN_NOT_FOUND' });
  });
});

describe('IngestionService.syncSportEvent refusals', () => {
  const EVENT_ID = '3c9e1f4a-2b7d-4e8f-a1c6-9d0b5e2f7a13';
  const event = buildSportEvent({
    id: EVENT_ID, sportLeagueId: 'pga-tour', sport: Sport.GOLF, status: SportEventStatus.IN_PROGRESS, syncProviderCode: ProviderCode.BALLDONTLIE,
    providerMappings: [{ providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', externalId: 'golf-open-2026' }],
  });
  const sportEvents = () => fakeSportEventRepo({ findSyncDetail: jest.fn().mockResolvedValue(event) });

  it('refuses with SPORT_PROVIDER_NOT_FOUND an event whose provider is not running here, naming it, and records no run', async () => {
    const runs = syncRuns();

    await expect(service({ registry: registryWith(null), syncRuns: runs, sportEvents: sportEvents() }).syncSportEvent(EVENT_ID, ['SCORES'], 'admin', 'a@x.test'))
      .rejects.toMatchObject({ code: 'SPORT_PROVIDER_NOT_FOUND', message: `Provider BALLDONTLIE, which syncs this ${Sport.GOLF} event, is not running here` });
    expect(runs.createWithJob).not.toHaveBeenCalled();
  });

  it('refuses with SPORT_PROVIDER_NOT_FOUND an event linked to a provider that is not registered, even when another provider is running', async () => {
    const runs = syncRuns();

    await expect(service({ registry: registryWith(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE })), syncRuns: runs, sportEvents: sportEvents() })
      .syncSportEvent(EVENT_ID, ['SCORES'], 'admin', 'a@x.test'))
      .rejects.toMatchObject({ code: 'SPORT_PROVIDER_NOT_FOUND' });
    expect(runs.createWithJob).not.toHaveBeenCalled();
  });

  it('answers the same refusals as a check, queuing nothing: a provider not running here, and a kind the event cannot run now (#3502)', async () => {
    const runs = syncRuns();
    const ingestion = service({ registry: registryWith(null), syncRuns: runs, sportEvents: sportEvents() });

    await expect(ingestion.eventSyncCheckOf(event, ['SCORES'])).resolves.toEqual({ runs: false, refusal: 'PROVIDER_NOT_RUNNING', providerCode: ProviderCode.BALLDONTLIE });
    await expect(ingestion.eventSyncCheckOf({ ...event, status: SportEventStatus.COMPLETED, endsBy: new Date('2020-01-01T00:00:00Z'), syncCorrectionHours: 1 }, ['SCORES']))
      .resolves.toMatchObject({ runs: false, refusal: { code: 'EVENT_SYNC_KIND_UNAVAILABLE'} });
    expect(runs.createWithJob).not.toHaveBeenCalled();
  });
});
