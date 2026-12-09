/**
 * The platform scoring profile repository against Postgres: every profile with its weights and the
 * sport leagues naming it, and whether an id names one.
 */
import { randomUUID } from 'node:crypto';
import { PrismaPlatformScoringProfileRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformScoringProfileRepository', () => {
  it('lists every scoring profile by code with its weights and the sport leagues naming it, and knows an id from an unknown one', async () => {
    const prisma = getPrisma();
    const repository = new PrismaPlatformScoringProfileRepository(getAppPrisma());
    const stored = await prisma.platformScoringProfile.findMany({ select: { id: true, code: true, _count: { select: { weights: true } } }, orderBy: { code: 'asc' } });
    const named = await prisma.sportLeague.groupBy({ by: ['platformScoringProfileId'], _count: { _all: true } });

    const profiles = await repository.findAll();

    expect(profiles.map(({ id, code, weights, sportLeagueCount }) => ({ id, code, weightCount: weights.length, sportLeagueCount }))).toEqual(stored.map((profile) => ({
      id: profile.id,
      code: profile.code,
      weightCount: profile._count.weights,
      sportLeagueCount: named.find((group) => group.platformScoringProfileId === profile.id)?._count._all ?? 0,
    })));
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.exists(stored[0].id)).resolves.toBe(true);
    await expect(repository.exists(randomUUID())).resolves.toBe(false);
  });
});
