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
import { ProviderCode, ProviderSyncRunStatus, Sport } from '@poolmaster/shared/domain';
import { createIngestionHandlers } from '../../../packages/core-api/src/modules/ingestion/handler';
import {
  ProviderSyncRunNotFoundError,
  IngestionService,
  type ProviderSummary,
} from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { ProviderSettingsService } from '../../../packages/core-api/src/modules/ingestion/provider-settings-service';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { eventsDocumentWire } from '../../support/provider-documents';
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
      providerCode: ProviderCode.BALLDONTLIE, providerName: 'Feed', status: null, errorRate: null, lastEventAt: null, activeEventCount: 0, requestsPerMinute: null,
      webhooksEnabled: false, syncedSportLeagueCount: 0, rateLimitedJobsLast24h: 0, settings: { ...balldontlieTestProvider(), webhookSecretSet: false },
    }])),
    getSyncRun: jest.fn((..._args: unknown[]) => Promise.resolve({ ...run, details: null })),
    syncSportEvent: jest.fn((..._args: unknown[]) => Promise.resolve({ sport: Sport.GOLF, eventId: 'e1', requestedKinds: ['SCORES'], submittedAt: AT, syncRuns: [run] })),
  } satisfies Partial<IngestionService>;
  return Object.assign(defaults, overrides);
}
/** The Providers page's saves, answering with BALLDONTLIE's row unless told otherwise. */
function providerSettings(overrides: Partial<Record<'updateProvider' | 'updateLeague' | 'createLeague', jest.Mock>> = {}) {
  return {
    updateProvider: jest.fn().mockResolvedValue({ provider: balldontlieTestProvider(), webhookSecretSet: true }),
    updateLeague: jest.fn().mockResolvedValue(BALLDONTLIE_TEST_LEAGUES[0]),
    createLeague: jest.fn().mockResolvedValue(BALLDONTLIE_TEST_LEAGUES[0]),
    ...overrides,
  };
}
const handlersOver = (fake: ReturnType<typeof service>, settings = providerSettings(), documents = { load: jest.fn() }, newest = { read: jest.fn() }, sample = { read: jest.fn() }) =>
  createIngestionHandlers(stubInstance(IngestionService, fake), stubInstance(ProviderSettingsService, settings), documents, newest, sample);

describe('ingestion provider and run handlers', () => {
  it('lists the registered providers with the range the API holds each setting to', async () => {
    const reply = await callHandler(handlersOver(service()).listProviders, stubRequest({}));

    expect(reply.body).toMatchObject({
      providers: [{ providerCode: ProviderCode.BALLDONTLIE, lastEventAt: null }],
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
      stubRequest({ params: { providerId: 'p1' }, body: { connection: { requestsPerMinute: 600 } } }),
    );

    expect(settings.updateProvider).toHaveBeenCalledWith('p1', { connection: { requestsPerMinute: 600 } });
    expect(reply.body).toMatchObject({ provider: { code: 'BALLDONTLIE', name: 'BALLDONTLIE', connection: { requestsPerMinute: 600 }, webhookSecretSet: true } });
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
      stubRequest({ params: { providerId: 'p1', providerLeagueId: 'l1' }, body: { isEnabled: false } }),
    )).rejects.toBe(boom);
  });

  it('answers 400 and saves nothing for a provider league save naming no setting, or one sync kind\'s expected gap twice', async () => {
    const settings = providerSettings();
    const gap = { syncKind: 'SCORES', expectedGapMinutes: 30 };
    const send = (body: Record<string, unknown>) => callHandler(handlersOver(service(), settings).updateProviderLeague, stubRequest({ params: { providerId: 'p1', providerLeagueId: 'l1' }, body }));

    const refusals = [await send({}), await send({ loadExpectations: [gap, gap] })];

    expect(refusals.map((res) => res.statusCode)).toEqual([400, 400]);
    expect(refusals.map((res) => res.body)).toMatchObject([
      { error: { code: 'FST_ERR_VALIDATION', details: [{ path: [], message: 'At least one league setting must be given.' }] } },
      { error: { code: 'FST_ERR_VALIDATION', details: [{ path: ['loadExpectations'], message: 'A sync kind may have one expected gap.' }] } },
    ]);
    expect(settings.updateLeague).not.toHaveBeenCalled();
  });

  it('adds a provider league and answers it with 201, and passes a refusal to add one on unchanged', async () => {
    const settings = providerSettings();
    const refused = providerSettings({ createLeague: jest.fn().mockRejectedValue(refusal('PROVIDER_LEAGUE_CODE_TAKEN', 409, 'Taken.')) });
    const body = { code: 'pga', name: 'PGA TOUR', sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 48 };
    const request = () => stubRequest({ params: { providerId: 'p1' }, body });

    const added = await callHandler(handlersOver(service(), settings).createProviderLeague, request());

    expect(settings.createLeague).toHaveBeenCalledWith('p1', body);
    expect(added).toMatchObject({ statusCode: 201, body: { league: { code: 'pga', name: 'PGA TOUR' } } });
    await expect(callHandler(handlersOver(service(), refused).createProviderLeague, request()))
      .rejects.toMatchObject({ statusCode: 409, code: 'PROVIDER_LEAGUE_CODE_TAKEN' });
  });

  it('loads a document that fits its kind: the decoded document and the caller go to the load, and its answer is sent with 202', async () => {
    const documents = { load: jest.fn().mockResolvedValue({ providerDocumentId: 'doc-1', syncsQueued: 2 }) };
    const body = eventsDocumentWire();

    const loaded = await callHandler(handlersOver(service(), providerSettings(), documents).loadProviderDocument, stubRequest({ body, authUser: authUser('admin-1') }));

    expect(loaded).toMatchObject({ statusCode: 202, body: { providerDocumentId: 'doc-1', syncsQueued: 2 } });
    expect(documents.load).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'EVENTS', events: [expect.objectContaining({ startDate: new Date(body.events[0].startDate) })] }),
      'admin-1',
    );
  });

  it('answers the last loaded document as the reader gives it, asking with null for an event or Season the query leaves out', async () => {
    const wire = eventsDocumentWire();
    const newest = { read: jest.fn().mockResolvedValue(wire) };
    const handlers = handlersOver(service(), providerSettings(), { load: jest.fn() }, newest);

    const season = await callHandler(handlers.getNewestProviderDocument, stubRequest({ query: { sportLeagueId: 'league-1', kind: 'EVENTS' } }));
    await callHandler(handlers.getNewestProviderDocument, stubRequest({ query: { sportLeagueId: 'league-1', kind: 'FIELD', sportEventId: 'event-1', sportLeagueSeasonId: 'season-1' } }));

    expect(season).toMatchObject({ statusCode: 200, body: wire });
    expect(newest.read).toHaveBeenNthCalledWith(1, { sportLeagueId: 'league-1', kind: 'EVENTS', sportEventId: null, sportLeagueSeasonId: null });
    expect(newest.read).toHaveBeenNthCalledWith(2, { sportLeagueId: 'league-1', kind: 'FIELD', sportEventId: 'event-1', sportLeagueSeasonId: 'season-1' });
  });

  it('answers a sample document as the reader gives it, asking with null for an event or Season the query leaves out', async () => {
    const wire = eventsDocumentWire();
    const sample = { read: jest.fn().mockResolvedValue(wire) };
    const handlers = handlersOver(service(), providerSettings(), { load: jest.fn() }, { read: jest.fn() }, sample);

    const answered = await callHandler(handlers.getSampleProviderDocument, stubRequest({ query: { sportLeagueId: 'league-1', kind: 'EVENTS' } }));

    expect(answered).toMatchObject({ statusCode: 200, body: wire });
    expect(sample.read).toHaveBeenCalledWith({ sportLeagueId: 'league-1', kind: 'EVENTS', sportEventId: null, sportLeagueSeasonId: null });
  });

  it('refuses a document in another shape version with 422 PROVIDER_DOCUMENT_SHAPE_VERSION before reading its content, and one that does not fit its kind with 400 naming the field; neither is loaded', async () => {
    const documents = { load: jest.fn() };
    const handlers = handlersOver(service(), providerSettings(), documents);
    const eventless = { ...eventsDocumentWire(), events: undefined };

    await expect(callHandler(handlers.loadProviderDocument, stubRequest({ body: { ...eventless, shapeVersion: 2 }, authUser: authUser() })))
      .rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_DOCUMENT_SHAPE_VERSION' });
    const unfit = await callHandler(handlers.loadProviderDocument, stubRequest({ body: eventless, authUser: authUser() }));

    expect(unfit).toMatchObject({ statusCode: 400, body: { error: { code: 'FST_ERR_VALIDATION', details: [{ path: ['events'] }] } } });
    expect(documents.load).not.toHaveBeenCalled();
  });

  it('answers a run with its details, and a missing run with 404 SYNC_RUN_NOT_FOUND', async () => {
    const found = await callHandler(handlersOver(service()).getSyncRun, stubRequest({ params: { syncRunId: 'run-1' } }));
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
      params, body: { kinds: ['SCORES'] }, authUser: admin,
    }));

    expect(fake.syncSportEvent).toHaveBeenCalledWith('e1', ['SCORES'], 'admin', 'admin@example.test');
    expect(reply).toMatchObject({ statusCode: 202, body: { eventId: 'e1', submittedAt: AT.toISOString(), syncRuns: [{ id: 'run-1' }] } });
  });

  it.each<[string, Error, number, string]>([
    ['a sport with no provider with 404 SPORT_PROVIDER_NOT_FOUND', refusal('SPORT_PROVIDER_NOT_FOUND', 404), 404, 'SPORT_PROVIDER_NOT_FOUND'],
    ['a test event, which its provider has no id for, with 409 EVENT_NOT_LINKED', refusal('EVENT_NOT_LINKED', 409, 'Not synced'), 409, 'EVENT_NOT_LINKED'],
    ['an unknown event with 404 EVENT_NOT_FOUND', refusal('EVENT_NOT_FOUND', 404, 'Missing'), 404, 'EVENT_NOT_FOUND'],
    ['a kind the event cannot run now with 409 EVENT_SYNC_KIND_UNAVAILABLE', refusal('EVENT_SYNC_KIND_UNAVAILABLE', 409, 'Not now'), 409, 'EVENT_SYNC_KIND_UNAVAILABLE'],
  ])('refuses a sync for %s', async (_label, error, status, code) => {
    const handlers = handlersOver(service({ syncSportEvent: () => Promise.reject(error) }));

    await expect(callHandler(handlers.submitEventSync, stubRequest({ params, body: { kinds: ['SCORES'] }, authUser: admin })))
      .rejects.toMatchObject({ statusCode: status, code });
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
