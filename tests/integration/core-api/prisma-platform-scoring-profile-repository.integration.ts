/**
 * The platform scoring profile repository against Postgres: every profile with its weights, and whether an id names one.
 */
import { randomUUID } from 'node:crypto';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformScoringProfileRepository', () => {
  it('lists every scoring profile by code with its weights and knows an id from an unknown one', async () => {
    const prisma = getPrisma();
    const repository = integrationOwners().profiles.platformScoringProfiles;
    const stored = await prisma.platformScoringProfile.findMany({ select: { id: true, code: true, _count: { select: { weights: true } } }, orderBy: { code: 'asc' } });

    const profiles = await repository.findAll();

    expect(profiles.map(({ id, code, weights }) => ({ id, code, weightCount: weights.length }))).toEqual(stored.map((profile) => ({
      id: profile.id,
      code: profile.code,
      weightCount: profile._count.weights,
    })));
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.exists(stored[0].id)).resolves.toBe(true);
    await expect(repository.exists(randomUUID())).resolves.toBe(false);
  });
});
