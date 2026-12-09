/**
 * The platform rating profile repository against Postgres: every profile with the sport leagues
 * naming it, and whether an id names one.
 */
import { randomUUID } from 'node:crypto';
import { PrismaPlatformRatingProfileRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformRatingProfileRepository', () => {
  it('lists every rating profile by code with the sport leagues naming it, and knows an id from an unknown one', async () => {
    const prisma = getPrisma();
    const repository = new PrismaPlatformRatingProfileRepository(getAppPrisma());
    const stored = await prisma.platformRatingProfile.findMany({ select: { id: true, code: true }, orderBy: { code: 'asc' } });
    const named = await prisma.sportLeague.groupBy({ by: ['platformRatingProfileId'], _count: { _all: true } });

    const profiles = await repository.findAll();

    expect(profiles.map(({ id, code, sportLeagueCount }) => ({ id, code, sportLeagueCount }))).toEqual(stored.map((profile) => ({
      ...profile,
      sportLeagueCount: named.find((group) => group.platformRatingProfileId === profile.id)?._count._all ?? 0,
    })));
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.exists(stored[0].id)).resolves.toBe(true);
    await expect(repository.exists(randomUUID())).resolves.toBe(false);
  });
});
