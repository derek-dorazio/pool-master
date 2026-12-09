/**
 * The ingestion route handlers (#1482), called with a stand-in ingestion service: the filters a
 * run list passes on, the status each sync refusal is sent with, and that an error the handler
 * does not own reaches the global error handler unchanged.
 */
import { expect } from '@jest/globals';
import {
  PROVIDER_LEAGUE_MINUTES_RANGE,
  PROVIDER_STAT_CORRECTION_HOURS_RANGE,
  PROVIDER_POLL_MINUTES_RANGE,
  PROVIDER_REQUESTS_PER_MINUTE_RANGE,
} from '../../../packages/shared/domain';
import { ProviderSyncRunStatus, Sport } from '@poolmaster/shared/domain';
import { SyncRequestValidationError } from '../../../packages/core-api/src/modules/ingestion/core/sync-orchestrator';
import { createIngestionHandlers } from '../../../packages/core-api/src/modules/ingestion/handler';
import {
  ProviderSyncRunNotFoundError,
  IngestionService,
  type ProviderSummary,
} from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { ProviderSettingsService } from '../../../packages/core-api/src/modules/ingestion/provider-settings-service';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { refusal } from '../../support/refusal';
import { buildProviderSyncRun } from '../../factories';
import { stubInstance } from '../../support/stub-instance';

const AT = new Date('2026-04-10T12:00:00.000Z');
const boom = new Error('feed down');
const run = buildProviderSyncRun({
  id: 'run-1', providerId: 'feed', sport: Sport.GOLF, eventId: 'e1', status: ProviderSyncRunStatus.SUBMITTED,
  startedAt: null, completedAt: null, createdAt: AT,
});

function service(overrides: Partial<IngestionService> = {}) {
  const defaults = {
    listProviders: jest.fn((..._args: unknown[]) => Promise.resolve<ProviderSummary[]>([{
      providerId: 'feed', providerName: 'Feed', status: null, errorRate: null, lastEventAt: null, activeEventCount: 0, requestsPerMinute: null,
      webhooksEnabled: false, syncedSportLeagueCount: 0, rateLimitedJobsLast24h: 0, settings: null,
    }])),
    listSyncRuns: jest.fn((..._args: unknown[]) => Promise.resolve([run])),
    getSyncRun: jest.fn((..._args: unknown[]) => Promise.resolve({ ...run, details: null })),
    syncSportEvent: jest.fn((..._args: unknown[]) => Promise.resolve({ sport: Sport.GOLF, eventId: 'e1', requestedKinds: ['SCORES'], submittedAt: AT, syncRuns: [run] })),
  } satisfies Partial<IngestionService>;
  return Object.assign(defaults, overrides);
}
/** The Providers page's saves, answering with BALLDONTLIE's row unless told otherwise. */
function providerSettings(overrides: Partial<Record<'updateProvider' | 'updateLeague', jest.Mock>> = {}) {
  return {
    updateProvider: jest.fn().mockResolvedValue({ provider: balldontlieTestProvider(), webhookSecretSet: true }),
    updateLeague: jest.fn().mockResolvedValue(BALLDONTLIE_TEST_LEAGUES[0]),
    ...overrides,
  };
}
const handlersOver = (fake: ReturnType<typeof service>, settings = providerSettings()) =>
  createIngestionHandlers(stubInstance(IngestionService, fake), stubInstance(ProviderSettingsService, settings));

describe('ingestion provider and run handlers', () => {
  it('lists the registered providers with the range the API holds each setting to', async () => {
    const reply = await callHandler(handlersOver(service()).listProviders, stubRequest({ contextLogger: false }));

    expect(reply.body).toMatchObject({
      providers: [{ providerId: 'feed', lastEventAt: null }],
      settingRanges: {
        requestsPerMinute: PROVIDER_REQUESTS_PER_MINUTE_RANGE,
        pollMinutes: PROVIDER_POLL_MINUTES_RANGE,
        leagueMinutes: PROVIDER_LEAGUE_MINUTES_RANGE,
        statCorrectionHours: PROVIDER_STAT_CORRECTION_HOURS_RANGE,
      },
    });
  });

  it('saves a provider\'s settings and answers its row with whether its webhook secret is set', async () => {
    const settings = providerSettings();
    const reply = await callHandler(
      handlersOver(service(), settings).updateProvider,
      stubRequest({ params: { providerId: 'p1' }, body: { requestsPerMinute: 600 } }),
    );

    expect(settings.updateProvider).toHaveBeenCalledWith('p1', { requestsPerMinute: 600 });
    expect(reply.body).toMatchObject({ provider: { code: 'BALLDONTLIE', name: 'BALLDONTLIE', requestsPerMinute: 600, webhookSecretSet: true } });
  });

  it('sends a refused provider save with its status and code, and passes any other failure on', async () => {
    const refused = providerSettings({ updateProvider: jest.fn().mockRejectedValue(refusal('PROVIDER_WEBHOOK_SECRET_MISSING', 422, 'Its secret is not set.')) });
    const failing = providerSettings({ updateProvider: jest.fn().mockRejectedValue(boom) });
    const request = () => stubRequest({ params: { providerId: 'p1' }, body: { webhooksEnabled: true } });

    await expect(callHandler(handlersOver(service(), refused).updateProvider, request()))
      .rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_WEBHOOK_SECRET_MISSING' });
    await expect(callHandler(handlersOver(service(), failing).updateProvider, request())).rejects.toBe(boom);
  });

  it('saves a provider league\'s settings, and sends one not found as 404 PROVIDER_LEAGUE_NOT_FOUND', async () => {
    const settings = providerSettings();
    const missing = providerSettings({ updateLeague: jest.fn().mockRejectedValue(refusal('PROVIDER_LEAGUE_NOT_FOUND', 404, 'Not found.')) });
    const request = () => stubRequest({ params: { providerId: 'p1', providerLeagueId: 'l1' }, body: { typicalGameMinutes: 200 } });

    const saved = await callHandler(handlersOver(service(), settings).updateProviderLeague, request());

    expect(settings.updateLeague).toHaveBeenCalledWith('p1', 'l1', { typicalGameMinutes: 200 });
    expect(saved.body).toMatchObject({ league: { code: 'pga', name: 'PGA TOUR' } });
    await expect(callHandler(handlersOver(service(), missing).updateProviderLeague, request()))
      .rejects.toMatchObject({ statusCode: 404, code: 'PROVIDER_LEAGUE_NOT_FOUND' });
  });

  it('passes any other failure saving a provider league on to the global error handler', async () => {
    const failing = providerSettings({ updateLeague: jest.fn().mockRejectedValue(boom) });

    await expect(callHandler(
      handlersOver(service(), failing).updateProviderLeague,
      stubRequest({ params: { providerId: 'p1', providerLeagueId: 'l1' }, body: {} }),
    )).rejects.toBe(boom);
  });

  it('lists sync runs with the query\'s window read as dates, and an omitted window as none', async () => {
    const fake = service();
    const handlers = handlersOver(fake);

    await callHandler(handlers.listSyncRuns, stubRequest({ query: { providerId: 'feed', from: '2026-04-01T00:00:00.000Z', to: '2026-04-30T00:00:00.000Z' } }));
    const reply = await callHandler(handlers.listSyncRuns, stubRequest({ query: {}, contextLogger: false }));

    expect(fake.listSyncRuns.mock.calls).toEqual([
      [{ providerId: 'feed', sport: undefined, status: undefined, from: new Date('2026-04-01T00:00:00.000Z'), to: new Date('2026-04-30T00:00:00.000Z') }],
      [{ providerId: undefined, sport: undefined, status: undefined, from: undefined, to: undefined }],
    ]);
    expect(reply.body).toMatchObject({ syncRuns: [{ id: 'run-1' }] });
  });

  it('answers a run with its details, and a missing run with 404 SYNC_RUN_NOT_FOUND', async () => {
    const found = await callHandler(handlersOver(service()).getSyncRun, stubRequest({ params: { syncRunId: 'run-1' }, contextLogger: false }));
    const missing = await callHandler(
      handlersOver(service({ getSyncRun: () => Promise.reject(new ProviderSyncRunNotFoundError('run-9')) })).getSyncRun,
      stubRequest({ params: { syncRunId: 'run-9' } }),
    );

    expect(found.body).toMatchObject({ id: 'run-1', details: null });
    expect(missing).toMatchObject({ statusCode: 404, body: { error: { code: 'SYNC_RUN_NOT_FOUND' } } });
  });

  it('passes any other failure reading a run on to the global error handler', async () => {
    const handlers = handlersOver(service({ getSyncRun: () => Promise.reject(boom) }));

    await expect(callHandler(handlers.getSyncRun, stubRequest({ params: { syncRunId: 'run-1' } }))).rejects.toBe(boom);
  });
});

describe('manual event sync handler', () => {
  const params = { eventId: 'e1' };
  const admin = authUser('admin', { isRootAdmin: true, email: 'admin@example.test' });

  it('submits a sync of the event by its own id as the signed-in root admin with 202 and the runs it queued', async () => {
    const fake = service();

    const reply = await callHandler(handlersOver(fake).submitEventSync, stubRequest({
      params, body: { kinds: ['SCORES'] }, authUser: admin, contextLogger: false,
    }));

    expect(fake.syncSportEvent).toHaveBeenCalledWith('e1', ['SCORES'], 'admin', 'admin@example.test');
    expect(reply).toMatchObject({ statusCode: 202, body: { eventId: 'e1', submittedAt: AT.toISOString(), syncRuns: [{ id: 'run-1' }] } });
  });

  it.each<[string, Error, number, string]>([
    ['a sport with no provider with 404 SPORT_PROVIDER_NOT_FOUND', refusal('SPORT_PROVIDER_NOT_FOUND', 404), 404, 'SPORT_PROVIDER_NOT_FOUND'],
    ['a test event, which its provider has no id for, with 409 EVENT_NOT_LINKED', refusal('EVENT_NOT_LINKED', 409, 'Not synced'), 409, 'EVENT_NOT_LINKED'],
    ['an unknown event with 404 EVENT_NOT_FOUND', refusal('EVENT_NOT_FOUND', 404, 'Missing'), 404, 'EVENT_NOT_FOUND'],
    ['a kind the event cannot run now with 422 EVENT_SYNC_KIND_UNAVAILABLE', refusal('EVENT_SYNC_KIND_UNAVAILABLE', 422, 'Not now'), 422, 'EVENT_SYNC_KIND_UNAVAILABLE'],
  ])('refuses a sync for %s', async (_label, error, status, code) => {
    const handlers = handlersOver(service({ syncSportEvent: () => Promise.reject(error) }));

    await expect(callHandler(handlers.submitEventSync, stubRequest({ params, body: { kinds: ['SCORES'] }, authUser: admin })))
      .rejects.toMatchObject({ statusCode: status, code });
  });

  it('refuses a sync that fails validation with 422 SYNC_REQUEST_INVALID and the validation code', async () => {
    const handlers = handlersOver(service({ syncSportEvent: () => Promise.reject(new SyncRequestValidationError('EMPTY_KIND_LIST', 'No feeds')) }));

    const reply = await callHandler(handlers.submitEventSync, stubRequest({ params, body: { kinds: [] }, authUser: admin }));

    expect(reply).toMatchObject({ statusCode: 422, body: { error: { code: 'SYNC_REQUEST_INVALID', details: { validationCode: 'EMPTY_KIND_LIST' } } } });
  });

  it('passes an unexpected sync failure on to the global error handler', async () => {
    const handlers = handlersOver(service({ syncSportEvent: () => Promise.reject(boom) }));

    await expect(callHandler(handlers.submitEventSync, stubRequest({ params, body: { kinds: ['SCORES'] }, authUser: admin }))).rejects.toBe(boom);
  });

  it('refuses a sync with no session with 401 AUTH_SESSION_REQUIRED', async () => {
    await expect(callHandler(handlersOver(service()).submitEventSync, stubRequest({ params, body: { kinds: ['SCORES'] } })))
      .rejects.toMatchObject({ statusCode: 401, code: 'AUTH_SESSION_REQUIRED' });
  });
});
