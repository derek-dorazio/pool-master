/**
 * The platform lock profile repository against Postgres (#3080): every profile, and one profile by id.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformLockProfileRepository', () => {
  it('lists every lock profile by code with its numbers and finds one by id, null for an unknown one', async () => {
    const prisma = getPrisma();
    const repository = integrationOwners().profiles.platformLockProfiles;
    const stored = await prisma.platformLockProfile.findMany({ select: { id: true, code: true, description: true, leadMinutes: true, fallbackDaysBefore: true, fallbackMinuteOfDay: true }, orderBy: { code: 'asc' } });

    const profiles = await repository.findAll();

    expect(profiles).toEqual(stored);
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.findById(stored[0].id)).resolves.toEqual(stored[0]);
    await expect(repository.findById(randomUUID())).resolves.toBeNull();
  });
});
