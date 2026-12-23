/**
 * Made-up test data is refused where the environment does not allow it (#3282). This boots the
 * real app (`buildApp`) as a staging task and sends a root admin's requests that would make test
 * data: each answers 403 TEST_DATA_NOT_ALLOWED and writes nothing.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ProviderCode, Sport } from '@poolmaster/shared/domain';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { eventsDocumentWire } from '../../support/provider-documents';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests, setIntegrationFirstRootAdminSignIn } from '../helpers';

const savedEnv = { ...process.env };
let staging: FastifyInstance;
const sportLeagueIds: string[] = [];

beforeAll(async () => {
  // The shared test app signs the root admin in; the staging app below verifies the same token.
  await setupIntegrationTests();
  Object.assign(process.env, {
    POOLMASTER_ENVIRONMENT: 'staging',
    APP_BASE_URL: 'https://staging.example.test',
    AUTO_START_SCHEDULER: 'false',
    // Importing the entry point would otherwise start a listening server.
    POOLMASTER_DISABLE_AUTO_START: 'true',
    // A deployed task refuses to start with no called provider built: a made-up key, never sent anywhere here.
    BALLDONTLIE_API_KEY: 'integration-test-key',
  });
  setIntegrationFirstRootAdminSignIn('test-data-not-allowed');
  const { buildApp } = await import('../../../packages/core-api/src/index');
  staging = buildApp();
  await staging.ready();
});

afterAll(async () => {
  await staging.close();
  process.env = { ...savedEnv };
  const prisma = getPrisma();
  await deleteTestSportLeagues(prisma, sportLeagueIds);
  // Nothing below should exist: removed all the same, so a failure here leaves no row for another test.
  await prisma.providerLeague.deleteMany({ where: { provider: { code: ProviderCode.TEST_DATA } } });
  await prisma.provider.deleteMany({ where: { code: ProviderCode.TEST_DATA } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('an environment that allows no test data', () => {
  it('refuses making the test data provider with 403 TEST_DATA_NOT_ALLOWED and makes no Provider row', async () => {
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await staging.inject({ method: 'POST', url: '/api/v1/ingestion/provider-settings/test-data', headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect(res.statusCode).toBe(403);
    expect(zErrorEnvelope.parse(res.json()).error.code).toBe('TEST_DATA_NOT_ALLOWED');
    expect(await getPrisma().provider.count({ where: { code: ProviderCode.TEST_DATA } })).toBe(0);
  });

  it('refuses creating a test slot with 403 TEST_DATA_NOT_ALLOWED and creates none', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `No test data ${randomUUID()}` });
    sportLeagueIds.push(league.id);
    const slots = () => getPrisma().sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueId: league.id } });
    const before = await slots();

    const res = await staging.inject({ method: 'POST', url: `/api/v1/sport-leagues/${league.id}/test-slots`, headers: admin.headers, payload: { slotDefinitionId: randomUUID(), label: 'A test slot', startsAt: '2027-01-10T00:00:00.000Z', startsAtPrecision: 'DATE_TIME' } });

    expect(res.statusCode).toBe(403);
    expect(zErrorEnvelope.parse(res.json()).error.code).toBe('TEST_DATA_NOT_ALLOWED');
    expect(await slots()).toBe(before);
  });

  it('refuses a document loaded for the test data provider with 403 TEST_DATA_NOT_ALLOWED and stores none, where a row of it exists', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const prisma = getPrisma();
    // A row such an environment should never hold, as one left by a restore from another environment would be.
    const provider = await prisma.provider.create({ data: { code: ProviderCode.TEST_DATA, name: 'Test data', syncStart: 'ON_LOAD', namesOurKeys: true }, select: { id: true } });
    // The staging app holds the rows it read as it started: a save makes it read them again.
    const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
    await staging.inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${poolmaster.id}`, headers: admin.headers, payload: { hasPlayerStats: poolmaster.hasPlayerStats } });
    const code = `none-${randomUUID().slice(0, 8)}`;
    const added = await staging.inject({
      method: 'POST', url: `/api/v1/ingestion/provider-settings/${provider.id}/leagues`, headers: admin.headers,
      payload: { code, name: 'No test data', sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 },
    });
    expect(added.statusCode).toBe(201);
    const league = await prisma.providerLeague.findFirstOrThrow({ where: { providerId: provider.id, code }, select: { id: true, code: true } });

    const res = await staging.inject({
      method: 'POST', url: '/api/v1/ingestion/provider-documents', headers: admin.headers,
      payload: { ...eventsDocumentWire({ providerLeagueCode: league.code }), providerCode: ProviderCode.TEST_DATA },
    });

    expect(res.statusCode).toBe(403);
    expect(zErrorEnvelope.parse(res.json()).error.code).toBe('TEST_DATA_NOT_ALLOWED');
    expect(await prisma.providerDocument.count({ where: { providerLeagueId: league.id } })).toBe(0);
  });

  it('refuses to start a task while a test data provider row exists, and starts once the row is gone', async () => {
    const prisma = getPrisma();
    await prisma.provider.upsert({
      where: { code: ProviderCode.TEST_DATA }, update: {}, create: { code: ProviderCode.TEST_DATA, name: 'Test data', syncStart: 'ON_LOAD', namesOurKeys: true },
    });
    const { buildApp } = await import('../../../packages/core-api/src/index');

    const refused = buildApp();
    await expect(refused.ready()).rejects.toThrow('A test data provider row exists in an environment that allows no test data.');
    await refused.close();

    await prisma.providerLeague.deleteMany({ where: { provider: { code: ProviderCode.TEST_DATA } } });
    await prisma.provider.deleteMany({ where: { code: ProviderCode.TEST_DATA } });
    const started = buildApp();
    await expect(started.ready()).resolves.toBeDefined();
    await started.close();
  });
});
