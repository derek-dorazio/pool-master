/**
 * The platform lock profile repository against Postgres (#3080): every profile with the sport
 * leagues naming it, and one profile by id.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { PrismaPlatformLockProfileRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformLockProfileRepository', () => {
  it('lists every lock profile by code with its numbers and the sport leagues naming it, and finds one by id, null for an unknown one', async () => {
    const prisma = getPrisma();
    const repository = new PrismaPlatformLockProfileRepository(getAppPrisma());
    const stored = await prisma.platformLockProfile.findMany({ select: { id: true, code: true, description: true, leadMinutes: true, fallbackDaysBefore: true, fallbackMinuteOfDay: true }, orderBy: { code: 'asc' } });
    const named = await prisma.sportLeague.groupBy({ by: ['platformLockProfileId'], _count: { _all: true } });

    const profiles = await repository.findAll();

    expect(profiles).toEqual(stored.map((profile) => ({
      ...profile,
      sportLeagueCount: named.find((group) => group.platformLockProfileId === profile.id)?._count._all ?? 0,
    })));
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.findById(stored[0].id)).resolves.toEqual(stored[0]);
    await expect(repository.findById(randomUUID())).resolves.toBeNull();
  });
});
