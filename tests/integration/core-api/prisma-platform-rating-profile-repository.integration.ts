/**
 * The platform rating profile repository against Postgres: every profile, and whether an id names one.
 */
import { randomUUID } from 'node:crypto';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformRatingProfileRepository', () => {
  it('lists every rating profile by code, and knows an id from an unknown one', async () => {
    const prisma = getPrisma();
    const repository = integrationOwners().profiles.platformRatingProfiles;
    const stored = await prisma.platformRatingProfile.findMany({ select: { id: true, code: true }, orderBy: { code: 'asc' } });

    const profiles = await repository.findAll();

    expect(profiles.map(({ id, code }) => ({ id, code }))).toEqual(stored);
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.exists(stored[0].id)).resolves.toBe(true);
    await expect(repository.exists(randomUUID())).resolves.toBe(false);
  });
});
