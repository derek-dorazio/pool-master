import jwt from 'jsonwebtoken';
import {
  ProviderManualSyncSubmissionResponseSchema,
  type ErrorEnvelope,
} from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { ingestionModule } from '../../../packages/core-api/src/modules/ingestion/routes';
import { globalErrorHandler } from '../../../packages/core-api/src/core/error-handler';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { IngestionService } from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { ProviderSettingsService } from '../../../packages/core-api/src/modules/ingestion/provider-settings-service';
import { buildTestFastify } from '../../support/test-fastify';
import { stubInstance } from '../../support/stub-instance';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET, TEST_TUNING } from '../../support/system-config';

const EVENT_ID = '00000000-0000-4000-8000-0000000000e1';

/**
 * #213 (access rule A10) — root-admin authority is a signed claim, so the token carries it. It
 * used to come from a mocked `user.findUnique` row while the token said nothing, which is the
 * arrangement the rule replaced.
 */
function authHeaders(userId: string, isRootAdmin: boolean): Record<string, string> {
  const token = jwt.sign(
    { sub: userId, email: `${userId}@example.test`, isRootAdmin } satisfies jwt.JwtPayload,
    TEST_JWT_SECRET,
    { expiresIn: '15m' },
  );

  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

function createIngestionServiceMock() {
  return {
    syncSportEvent: jest.fn().mockResolvedValue({
      sport: 'GOLF',
      eventId: EVENT_ID,
      requestedKinds: ['SCORES'],
      submittedAt: new Date('2026-05-30T00:00:00.000Z'),
      syncRuns: [],
    }),
  };
}

async function buildIngestionSyncApp() {
  const app = buildTestFastify();
  const providerService = createIngestionServiceMock();
  const providerSettings = { updateProvider: jest.fn(), updateLeague: jest.fn() };
  // No `user.findUnique` stub: authorization reads the token claim and never the row (A10).
  app.setErrorHandler(globalErrorHandler);
  // Registered as the app registers it: the guard decides the module's `ROOT_ADMIN` routes at
  // onRequest, and the auth guard's preHandler sets the user the handlers read.
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  await app.register(ingestionModule, {
    prefix: '/api/v1/ingestion',
    documentBodyLimitBytes: TEST_TUNING.bodyBytes.document,
    ingestionService: stubInstance(IngestionService, providerService),
    providerRegistry: stubInstance(ProviderRegistry, {}),
    providerDocuments: { load: jest.fn() },
    newestProviderDocuments: { read: jest.fn() },
    sampleProviderDocuments: { read: jest.fn() },
    leagueEventsSync: { syncNowJob: jest.fn() },
    providerRemap: { remapJob: jest.fn() },
    jobs: { enqueueRequestReturning: jest.fn() },
    activity: { present: jest.fn() },
    providerSettings: stubInstance(ProviderSettingsService, providerSettings),
  });
  await app.ready();

  return { app, providerService, providerSettings };
}

describe('pool-master-rop.68.4.1 ingestion sync route authorization', () => {
  it('#126: there is no sport-level sync route — a root admin submitting one gets 404 and no sync runs', async () => {
    const { app, providerService } = await buildIngestionSyncApp();

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/sports/GOLF/sync',
      headers: authHeaders('root-admin-user', true),
      payload: {
        kinds: ['EVENTSCHEDULE'],
      },
    });

    expect(res.statusCode).toBe(404);
    expect(providerService.syncSportEvent).not.toHaveBeenCalled();

    await app.close();
  });

  it('pool-master-rop.68.4.1 refuses a member\'s event sync with 403 ROOT_ADMIN_ACCESS_REQUIRED before it is submitted', async () => {
    const { app, providerService } = await buildIngestionSyncApp();

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/events/${EVENT_ID}/sync`,
      headers: authHeaders('member-user', false),
      payload: { kinds: ['SCORES'] },
    });

    expect(res.statusCode).toBe(403);
    expect(zErrorEnvelope.safeParse(res.json()).success).toBe(true);
    expect(res.json<ErrorEnvelope>().error.code).toBe('ROOT_ADMIN_ACCESS_REQUIRED');
    expect(providerService.syncSportEvent).not.toHaveBeenCalled();

    await app.close();
  });

  it('pool-master-rop.68.4.1 accepts a root admin\'s event sync by the event\'s own id with 202 and submits it as that admin', async () => {
    const { app, providerService } = await buildIngestionSyncApp();

    const eventRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/events/${EVENT_ID}/sync`,
      headers: authHeaders('root-admin-user', true),
      payload: { kinds: ['SCORES'] },
    });
    expect(eventRes.statusCode).toBe(202);
    expect(ProviderManualSyncSubmissionResponseSchema.safeParse(eventRes.json()).success).toBe(true);
    expect(providerService.syncSportEvent).toHaveBeenCalledWith(EVENT_ID, ['SCORES'], 'root-admin-user', 'root-admin-user@example.test');

    await app.close();
  });

  it('refuses with 400 an event sync whose event id is not a uuid, before any sync is submitted', async () => {
    const { app, providerService } = await buildIngestionSyncApp();

    const eventRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/events/event-1/sync',
      headers: authHeaders('root-admin-user', true),
      payload: { kinds: ['SCORES'] },
    });

    expect(eventRes.statusCode).toBe(400);
    expect(providerService.syncSportEvent).not.toHaveBeenCalled();

    await app.close();
  });

  it('refuses a member\'s provider settings and provider league saves with 403 before either is saved (#1997)', async () => {
    const { app, providerSettings } = await buildIngestionSyncApp();

    const provider = await app.inject({ method: 'PATCH', url: '/api/v1/ingestion/provider-settings/00000000-0000-4000-8000-000000000001', headers: authHeaders('member-user', false), payload: { requestsPerMinute: 600 } });
    const league = await app.inject({ method: 'PATCH', url: '/api/v1/ingestion/provider-settings/00000000-0000-4000-8000-000000000001/leagues/00000000-0000-4000-8000-000000000002', headers: authHeaders('member-user', false), payload: { typicalGameMinutes: 200 } });

    expect([provider.statusCode, league.statusCode]).toEqual([403, 403]);
    expect(providerSettings.updateProvider).not.toHaveBeenCalled();
    expect(providerSettings.updateLeague).not.toHaveBeenCalled();

    await app.close();
  });

  it('refuses with 400 a provider rate outside the range a provider may be set to, before it is saved', async () => {
    const { app, providerSettings } = await buildIngestionSyncApp();

    const res = await app.inject({ method: 'PATCH', url: '/api/v1/ingestion/provider-settings/00000000-0000-4000-8000-000000000001', headers: authHeaders('root-admin-user', true), payload: { connection: { requestsPerMinute: 0 } } });

    expect(res.statusCode).toBe(400);
    expect(providerSettings.updateProvider).not.toHaveBeenCalled();

    await app.close();
  });
});
